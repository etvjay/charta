import { createHmac, randomBytes } from "node:crypto";
import type { SqliteDb } from "../db/sqlite.js";

export type WebhookEventType = "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired";

export interface WebhookSubscription {
  webhookId: string;
  ownerAddress: string;
  url: string;
  events: WebhookEventType[];
  active: boolean;
}

function assertSafeWebhookUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid webhook URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Webhook URL must use https://");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "[::]" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(::ffff:|fc|fd|fe80)/i.test(host.replace(/^\[|\]$/g, ""))
  ) {
    throw new Error("Webhook URL targets a forbidden private or loopback host");
  }
}

export class WebhookService {
  constructor(
    private readonly db: SqliteDb,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  registerWebhook(
    ownerAddress: string,
    url: string,
    events: WebhookEventType[]
  ): { webhookId: string; secret: string; url: string; events: WebhookEventType[] } {
    assertSafeWebhookUrl(url);
    if (events.length === 0) {
      throw new Error("At least one webhook event type is required");
    }

    const webhookId = `wh_${randomBytes(6).toString("hex")}`;
    const secret = `whsec_${randomBytes(24).toString("hex")}`;

    this.db
      .prepare(
        `INSERT INTO webhooks (webhook_id, owner_address, url, secret, events_json, active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      )
      .run(webhookId, ownerAddress, url, secret, JSON.stringify(events), new Date().toISOString());

    return { webhookId, secret, url, events };
  }

  listWebhooks(ownerAddress: string): WebhookSubscription[] {
    const rows = this.db
      .prepare(
        `SELECT webhook_id, owner_address, url, events_json, active
         FROM webhooks WHERE LOWER(owner_address) = LOWER(?) ORDER BY created_at DESC`
      )
      .all(ownerAddress) as Array<{
      webhook_id: string;
      owner_address: string;
      url: string;
      events_json: string;
      active: number;
    }>;

    return rows.map((r) => ({
      webhookId: r.webhook_id,
      ownerAddress: r.owner_address,
      url: r.url,
      events: JSON.parse(r.events_json) as WebhookEventType[],
      active: r.active === 1,
    }));
  }

  revokeWebhook(webhookId: string, ownerAddress: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE webhooks SET active = 0 WHERE webhook_id = ? AND LOWER(owner_address) = LOWER(?)`
      )
      .run(webhookId, ownerAddress);
    return Number(res.changes ?? 0) > 0;
  }

  signPayload(secret: string, timestampSec: string, bodyJson: string): string {
    return createHmac("sha256", secret).update(`${timestampSec}.${bodyJson}`).digest("hex");
  }

  async dispatchEvent(
    ownerAddress: string,
    eventType: WebhookEventType,
    payload: Record<string, unknown>
  ): Promise<{ sent: number; failed: number }> {
    const rows = this.db
      .prepare(
        `SELECT webhook_id, url, secret, events_json FROM webhooks
         WHERE LOWER(owner_address) = LOWER(?) AND active = 1`
      )
      .all(ownerAddress) as {
      webhook_id: string;
      url: string;
      secret: string;
      events_json: string;
    }[];

    let sent = 0;
    let failed = 0;
    const bodyJson = JSON.stringify({ event: eventType, data: payload, sentAt: new Date().toISOString() });

    for (const wh of rows) {
      const events = JSON.parse(wh.events_json) as WebhookEventType[];
      if (!events.includes(eventType)) continue;

      const ts = Math.floor(Date.now() / 1000).toString();
      const sig = this.signPayload(wh.secret, ts, bodyJson);

      let statusCode = 0;
      let delivered = 0;
      try {
        const res = await this.fetchFn(wh.url, {
          method: "POST",
          signal: AbortSignal.timeout(5000),
          headers: {
            "Content-Type": "application/json",
            "X-QIE-Event": eventType,
            "X-QIE-Timestamp": ts,
            "X-QIE-Signature-256": `sha256=${sig}`,
          },
          body: bodyJson,
        });
        statusCode = res.status;
        if (res.ok) {
          delivered = 1;
          sent += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }

      this.db
        .prepare(
          `INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status_code, attempts, delivered, created_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`
        )
        .run(wh.webhook_id, eventType, bodyJson, statusCode, delivered, new Date().toISOString());
    }

    return { sent, failed };
  }
}
