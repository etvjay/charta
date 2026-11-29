import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getAddress, isAddress, verifyMessage } from "ethers";
import type { FastifyRequest } from "fastify";
import type { ApiKeyIdentity } from "../domain/types.js";
import type { DbClient } from "../db/client.js";
import type { ApiKeyService, ManagedApiKey, OrgRole } from "./apiKeyService.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Raw request body bytes exactly as received. Set by the body parsers in app.ts. */
    rawBody?: Buffer;
  }
}

const AUTH_MAX_AGE_MS = 5 * 60 * 1000;
const AUTH_CLOCK_SKEW_MS = 60 * 1000;
/** A nonce can only be replayed while its signed timestamp is inside the window, so older rows are dead. */
export const AUTH_NONCE_RETENTION_MS = AUTH_MAX_AGE_MS + AUTH_CLOCK_SKEW_MS;

export const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;

export interface SessionConfig {
  secret: Buffer;
  ttlMs: number;
}

export function newSessionConfig(ttlMs?: number, secret?: string): SessionConfig {
  return { secret: secret ? Buffer.from(secret, "utf8") : randomBytes(32), ttlMs: ttlMs ?? DEFAULT_SESSION_TTL_MS };
}

function sign(secret: Buffer, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** A session token is "address.expiry.mac". It stands in for a wallet signature on routes that allow it. */
export function issueSessionToken(config: SessionConfig, address: string): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + config.ttlMs;
  const payload = `${address.toLowerCase()}.${expiresAt}`;
  return { token: `${payload}.${sign(config.secret, payload)}`, expiresAt };
}

export function verifySessionToken(config: SessionConfig, token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [address, expiry, mac] = parts;
  if (!isAddress(address) || !/^\d{1,15}$/.test(expiry)) return null;
  const expected = Buffer.from(sign(config.secret, `${address}.${expiry}`));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (Number(expiry) <= Date.now()) return null;
  return getAddress(address);
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 401
  ) {
    super(message);
    this.name = "AuthError";
  }
}

/** SHA-256 hex of the raw body bytes. An absent body hashes as the empty string. */
export function bodySha256Hex(rawBody: Buffer | undefined): string {
  return createHash("sha256").update(rawBody ?? Buffer.alloc(0)).digest("hex");
}

/**
 * SPEC B signed message: QIE-DEAL-API:METHOD:url:timestamp:nonce:bodySha256.
 * url is req.url (path and query exactly as sent).
 */
export function buildAuthChallenge(
  method: string,
  url: string,
  timestampRaw: string,
  nonce: string,
  rawBody: Buffer | undefined
): string {
  return `QIE-DEAL-API:${method.toUpperCase()}:${url}:${timestampRaw}:${nonce}:${bodySha256Hex(rawBody)}`;
}

/** Readable message that wallets show in full. The legacy QIE-DEAL-API format is still accepted. */
export function buildReadableChallenge(
  wallet: string,
  method: string,
  url: string,
  timestampRaw: string,
  nonce: string,
  rawBody: Buffer | undefined
): string {
  return [
    "Charta API request",
    "This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.",
    "",
    `Wallet: ${wallet.toLowerCase()}`,
    `Request: ${method.toUpperCase()} ${url}`,
    `Time: ${timestampRaw}`,
    `Nonce: ${nonce}`,
    `Body SHA-256: ${bodySha256Hex(rawBody)}`,
  ].join("\n");
}

export async function verifyDualFactorAuth(
  req: FastifyRequest,
  keySource: ApiKeyService | Record<string, ApiKeyIdentity>,
  db?: DbClient,
  allowedRoles?: OrgRole[],
  options: { walletOnly?: boolean; session?: SessionConfig; allowSession?: boolean } = {}
): Promise<ManagedApiKey> {
  const apiKey = req.headers["x-api-key"];
  const sessionToken = req.headers["x-session-token"];
  if (typeof sessionToken === "string" && apiKey === undefined && options.walletOnly && options.session && options.allowSession !== false) {
    const actor = verifySessionToken(options.session, sessionToken);
    if (!actor) throw new AuthError("Invalid or expired session");
    const record: ManagedApiKey = {
      keyId: `wallet:${actor.toLowerCase()}`,
      actorAddress: actor,
      qieId: `wallet:${actor.toLowerCase()}`,
      role: "OPERATOR",
      revoked: false,
      createdAt: "",
    };
    if (allowedRoles && !allowedRoles.includes(record.role)) {
      throw new AuthError(`Forbidden: role ${record.role} lacks permission`, 403);
    }
    return record;
  }
  const walletAddress = req.headers["x-wallet-address"];
  const signature = req.headers["x-wallet-signature"];
  const timestampRaw = req.headers["x-auth-timestamp"];
  const nonce = req.headers["x-auth-nonce"];

  // Wallet-only mode applies only when no key is sent. A key that is present is always checked.
  const walletOnly = Boolean(options.walletOnly) && apiKey === undefined;

  if (
    (typeof apiKey !== "string" && !walletOnly) ||
    typeof walletAddress !== "string" ||
    typeof signature !== "string" ||
    typeof timestampRaw !== "string" ||
    typeof nonce !== "string" ||
    nonce.length < 8 ||
    nonce.length > 128
  ) {
    throw new AuthError("Missing dual-factor authentication headers");
  }

  // GET and HEAD carry no body. A body is not hashed or signed, so it is refused before any signature check.
  if (req.method === "GET" || req.method === "HEAD") {
    const contentLength = req.headers["content-length"];
    if ((contentLength !== undefined && contentLength !== "0") || req.headers["transfer-encoding"] !== undefined) {
      throw new AuthError("Request body not allowed on GET or HEAD", 400);
    }
  }

  let keyRecord: ManagedApiKey | null = null;
  if (walletOnly) {
    if (!isAddress(walletAddress as string)) throw new AuthError("Invalid wallet address");
    // The signature check below must recover exactly this address. Limited role: no key issuance, webhooks, or QIE ID admin.
    const actor = getAddress(walletAddress as string);
    keyRecord = {
      keyId: `wallet:${actor.toLowerCase()}`,
      actorAddress: actor,
      qieId: `wallet:${actor.toLowerCase()}`,
      role: "OPERATOR",
      revoked: false,
      createdAt: "",
    };
  } else if ("resolveKey" in keySource && typeof keySource.resolveKey === "function") {
    keyRecord = await (keySource as ApiKeyService).resolveKey(apiKey as string);
  } else {
    const staticRec = (keySource as Record<string, ApiKeyIdentity>)[apiKey as string];
    if (staticRec) {
      keyRecord = {
        keyId: "static",
        actorAddress: staticRec.actorAddress,
        qieId: staticRec.qieId,
        role: "ORG_ADMIN",
        revoked: false,
        createdAt: "",
      };
    }
  }

  if (!keyRecord) {
    throw new AuthError("Invalid or revoked API key");
  }

  if (!/^\d{1,15}$/.test(timestampRaw)) {
    throw new AuthError("Expired or invalid auth timestamp");
  }
  const timestamp = Number(timestampRaw);
  if (Math.abs(Date.now() - timestamp) > AUTH_MAX_AGE_MS) {
    throw new AuthError("Expired or invalid auth timestamp");
  }

  const readable = buildReadableChallenge(walletAddress, req.method, req.url, timestampRaw, nonce, req.rawBody);
  const legacy = buildAuthChallenge(req.method, req.url, timestampRaw, nonce, req.rawBody);

  let recovered: string;
  try {
    recovered = verifyMessage(readable, signature);
    if (recovered.toLowerCase() !== walletAddress.toLowerCase()) recovered = verifyMessage(legacy, signature);
  } catch {
    throw new AuthError("Malformed wallet signature");
  }

  if (
    recovered.toLowerCase() !== walletAddress.toLowerCase() ||
    recovered.toLowerCase() !== keyRecord.actorAddress.toLowerCase()
  ) {
    throw new AuthError("Wallet signature does not match API key identity");
  }

  if (db) {
    const actorKey = keyRecord.actorAddress.toLowerCase();
    // created_at_ms holds the signed timestamp, so pruning by it removes only nonces that can no
    // longer pass the timestamp check.
    await db.run("DELETE FROM auth_nonces WHERE created_at_ms < ?", [Date.now() - AUTH_NONCE_RETENTION_MS]);
    // Atomic insert: a replayed (actor, nonce) pair conflicts and inserts nothing.
    const inserted = await db.run(
      `INSERT INTO auth_nonces (actor_address, nonce, created_at_ms) VALUES (?, ?, ?)
       ON CONFLICT (actor_address, nonce) DO NOTHING`,
      [actorKey, nonce, timestamp]
    );
    if (inserted.changes === 0) {
      throw new AuthError("Auth nonce already used");
    }
  }

  if (allowedRoles && !allowedRoles.includes(keyRecord.role)) {
    throw new AuthError(`Forbidden: role ${keyRecord.role} lacks permission`, 403);
  }

  return keyRecord;
}
