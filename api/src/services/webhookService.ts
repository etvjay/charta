import { createHmac, randomBytes } from "node:crypto";
import type { DbClient } from "../db/client.js";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "../crypto/secretBox.js";
import { httpsPost } from "../net/httpsPost.js";
import { defaultHostResolver, resolveWebhookTarget, type HostResolver } from "../net/webhookTarget.js";

export type WebhookEventType = "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired";

export interface WebhookSubscription {
  webhookId: string;
  ownerAddress: string;
  url: string;
  events: WebhookEventType[];
  active: boolean;
}

export const WEBHOOK_TIMEOUT_MS = 5_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 16 * 1024;

export interface WebhookTransportRequest {
  hostname: string;
  address: string;
  family: 4 | 6;
  port: number;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface WebhookTransportResponse {
  status: number;
  location?: string;
}

/** Performs one delivery to an already validated address. Injected in tests. */
export type WebhookTransport = (req: WebhookTransportRequest) => Promise<WebhookTransportResponse>;

const defaultTransport: WebhookTransport = async (req) => {
  const res = await httpsPost(req);
  return { status: res.status, location: res.location };
};

const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = ["deal.funded", "leg.approved", "leg.settled", "deal.expired"];
const MAX_WEBHOOK_EVENTS = 4;
const WEBHOOK_EVENTS_MESSAGE = "events must be an array of 1 to 4 unique supported event types";

/** Raised for a client-supplied webhook request that fails validation. The message is safe to show. */
export class WebhookRequestError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "WebhookRequestError";
  }
}

/** Accepts 1 to 4 unique supported event types. Anything else (object, unknown, duplicate) is refused. */
function validateWebhookEvents(events: unknown): WebhookEventType[] {
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_WEBHOOK_EVENTS) {
    throw new WebhookRequestError(WEBHOOK_EVENTS_MESSAGE);
  }
  const seen = new Set<string>();
  for (const event of events) {
    if (typeof event !== "string" || !WEBHOOK_EVENT_TYPES.includes(event as WebhookEventType) || seen.has(event)) {
      throw new WebhookRequestError(WEBHOOK_EVENTS_MESSAGE);
    }
    seen.add(event);
  }
  return events as WebhookEventType[];
}

/** Parses a stored events_json value. Returns null when it is unreadable, so one bad row cannot stop delivery. */
function parseStoredEvents(json: string): WebhookEventType[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as WebhookEventType[]) : null;
  } catch {
    return null;
  }
}

/** Raised when webhook registration is attempted without WEBHOOK_ENCRYPTION_KEY. */
export class WebhookConfigError extends Error {
  readonly statusCode = 503;

  constructor(message = "Webhook registration is unavailable: WEBHOOK_ENCRYPTION_KEY is not configured") {
    super(message);
    this.name = "WebhookConfigError";
  }
}

/** Active webhook registrations allowed per owner. Revoked registrations do not count. */
export const MAX_ACTIVE_WEBHOOKS_PER_OWNER = 10;

/** Raised when an owner already has MAX_ACTIVE_WEBHOOKS_PER_OWNER active registrations. */
export class WebhookLimitError extends Error {
  readonly statusCode = 409;

  constructor(message = "Webhook limit reached") {
    super(message);
    this.name = "WebhookLimitError";
  }
}

export interface WebhookServiceOptions {
  transport?: WebhookTransport;
  resolver?: HostResolver;
  /** 32-byte AES-256-GCM key. Null or undefined disables registration and refuses stored secrets. */
  encryptionKey?: Buffer | null;
}

export class WebhookService {
  private readonly transport: WebhookTransport;
  private readonly resolver: HostResolver;
  private readonly key: Buffer | null;

  constructor(
    private readonly db: DbClient,
    options: WebhookServiceOptions = {}
  ) {
    this.transport = options.transport ?? defaultTransport;
    this.resolver = options.resolver ?? defaultHostResolver;
    this.key = options.encryptionKey ?? null;
  }

  hasEncryptionKey(): boolean {
    return this.key !== null;
  }

  /** `events` is untrusted input: it must be an array of 1 to 4 unique supported event types. */
  async registerWebhook(
    ownerAddress: string,
    url: string,
    events: unknown
  ): Promise<{ webhookId: string; secret: string; url: string; events: WebhookEventType[] }> {
    if (this.key === null) {
      throw new WebhookConfigError();
    }
    const validEvents = validateWebhookEvents(events);
    await resolveWebhookTarget(url, this.resolver);

    const webhookId = `wh_${randomBytes(6).toString("hex")}`;
    const secret = `whsec_${randomBytes(24).toString("hex")}`;
    const stored = encryptSecret(secret, this.key, webhookId);

    // The count and the insert are one statement, so concurrent registrations cannot pass the cap together.
    const inserted = await this.db.run(
      `INSERT INTO webhooks (webhook_id, owner_address, url, secret, events_json, active, created_at)
       SELECT ?, ?, ?, ?, ?, 1, ?
       WHERE (SELECT COUNT(*) FROM webhooks WHERE LOWER(owner_address) = LOWER(?) AND active = 1) < ?`,
      [
        webhookId,
        ownerAddress,
        url,
        stored,
        JSON.stringify(validEvents),
        new Date().toISOString(),
        ownerAddress,
        MAX_ACTIVE_WEBHOOKS_PER_OWNER,
      ]
    );
    if (inserted.changes === 0) {
      throw new WebhookLimitError();
    }

    return { webhookId, secret, url, events: validEvents };
  }

  /**
   * Encrypts any plaintext secrets left from before encryption was enabled. Without a key, such
   * rows are counted as unusable and are never delivered.
   */
  async reencryptLegacySecrets(): Promise<{ reencrypted: number; unusable: number }> {
    const rows = await this.db.query<{ webhook_id: string; secret: string }>(
      "SELECT webhook_id, secret FROM webhooks"
    );
    let reencrypted = 0;
    let unusable = 0;
    for (const row of rows) {
      if (isEncryptedSecret(row.secret)) continue;
      if (this.key === null) {
        unusable += 1;
        continue;
      }
      const stored = encryptSecret(row.secret, this.key, row.webhook_id);
      await this.db.run("UPDATE webhooks SET secret = ? WHERE webhook_id = ?", [stored, row.webhook_id]);
      reencrypted += 1;
    }
    return { reencrypted, unusable };
  }

  async listWebhooks(ownerAddress: string): Promise<WebhookSubscription[]> {
    const rows = await this.db.query<{
      webhook_id: string;
      owner_address: string;
      url: string;
      events_json: string;
      active: number;
    }>(
      `SELECT webhook_id, owner_address, url, events_json, active
       FROM webhooks WHERE LOWER(owner_address) = LOWER(?) ORDER BY created_at DESC`,
      [ownerAddress]
    );

    return rows.map((r) => ({
      webhookId: r.webhook_id,
      ownerAddress: r.owner_address,
      url: r.url,
      events: JSON.parse(r.events_json) as WebhookEventType[],
      active: Number(r.active) === 1,
    }));
  }

  async revokeWebhook(webhookId: string, ownerAddress: string): Promise<boolean> {
    const res = await this.db.run(
      `UPDATE webhooks SET active = 0 WHERE webhook_id = ? AND LOWER(owner_address) = LOWER(?)`,
      [webhookId, ownerAddress]
    );
    return Number(res.changes ?? 0) > 0;
  }

  signPayload(secret: string, timestampSec: string, bodyJson: string): string {
    return createHmac("sha256", secret).update(`${timestampSec}.${bodyJson}`).digest("hex");
  }

  private openSecret(stored: string, webhookId: string): string {
    if (!isEncryptedSecret(stored)) {
      throw new Error("plaintext webhook secret refused; it must be re-encrypted");
    }
    if (this.key === null) {
      throw new WebhookConfigError();
    }
    return decryptSecret(stored, this.key, webhookId);
  }

  async dispatchEvent(
    ownerAddress: string,
    eventType: WebhookEventType,
    payload: Record<string, unknown>
  ): Promise<{ sent: number; failed: number }> {
    const rows = await this.db.query<{
      webhook_id: string;
      url: string;
      secret: string;
      events_json: string;
    }>(
      `SELECT webhook_id, url, secret, events_json FROM webhooks
       WHERE LOWER(owner_address) = LOWER(?) AND active = 1`,
      [ownerAddress]
    );

    let sent = 0;
    let failed = 0;
    const bodyJson = JSON.stringify({ event: eventType, data: payload, sentAt: new Date().toISOString() });

    for (const wh of rows) {
      const events = parseStoredEvents(wh.events_json);
      if (events === null) {
        console.error(`webhook ${wh.webhook_id}: stored event list is unreadable; delivery skipped`);
        continue;
      }
      if (!events.includes(eventType)) continue;

      const ts = Math.floor(Date.now() / 1000).toString();
      let statusCode = 0;
      let delivered = 0;
      try {
        const secret = this.openSecret(wh.secret, wh.webhook_id);
        // Re-validate at every delivery: DNS may have changed since registration.
        const target = await resolveWebhookTarget(wh.url, this.resolver);
        const sig = this.signPayload(secret, ts, bodyJson);
        const res = await this.transport({
          hostname: target.hostname,
          address: target.address,
          family: target.family,
          port: 443,
          path: target.path,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(bodyJson)),
            "X-QIE-Event": eventType,
            "X-QIE-Timestamp": ts,
            "X-QIE-Signature-256": `sha256=${sig}`,
          },
          body: bodyJson,
          timeoutMs: WEBHOOK_TIMEOUT_MS,
          maxResponseBytes: WEBHOOK_MAX_RESPONSE_BYTES,
        });
        statusCode = res.status;
        if (res.status >= 200 && res.status < 300) {
          delivered = 1;
          sent += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }

      await this.db.run(
        `INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status_code, attempts, delivered, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [wh.webhook_id, eventType, bodyJson, statusCode, delivered, new Date().toISOString()]
      );
    }

    return { sent, failed };
  }
}
