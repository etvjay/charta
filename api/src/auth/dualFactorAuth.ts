import { verifyMessage } from "ethers";
import type { FastifyRequest } from "fastify";
import type { ApiKeyIdentity } from "../domain/types.js";
import type { SqliteDb } from "../db/sqlite.js";

const AUTH_MAX_AGE_MS = 5 * 60 * 1000;

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export function verifyDualFactorAuth(
  req: FastifyRequest,
  apiKeys: Record<string, ApiKeyIdentity>,
  db?: SqliteDb
): ApiKeyIdentity {
  const apiKey = req.headers["x-api-key"];
  const walletAddress = req.headers["x-wallet-address"];
  const signature = req.headers["x-wallet-signature"];
  const timestampRaw = req.headers["x-auth-timestamp"];
  const nonce = req.headers["x-auth-nonce"];

  if (
    typeof apiKey !== "string" ||
    typeof walletAddress !== "string" ||
    typeof signature !== "string" ||
    typeof timestampRaw !== "string" ||
    typeof nonce !== "string" ||
    nonce.length < 8
  ) {
    throw new AuthError("Missing dual-factor authentication headers");
  }

  const keyRecord = apiKeys[apiKey];
  if (!keyRecord) {
    throw new AuthError("Invalid API key");
  }

  const timestamp = Number(timestampRaw);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > AUTH_MAX_AGE_MS) {
    throw new AuthError("Expired or invalid auth timestamp");
  }

  const challenge = `QIE-DEAL-API:${req.method.toUpperCase()}:${req.url}:${timestampRaw}:${nonce}`;

  let recovered: string;
  try {
    recovered = verifyMessage(challenge, signature);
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
    const existing = db
      .prepare("SELECT nonce FROM auth_nonces WHERE actor_address = ? AND nonce = ?")
      .get(actorKey, nonce) as { nonce: string } | undefined;
    if (existing) {
      throw new AuthError("Auth nonce already used");
    }
    db.prepare("INSERT INTO auth_nonces (actor_address, nonce, created_at_ms) VALUES (?, ?, ?)").run(
      actorKey,
      nonce,
      Date.now()
    );
  }

  return keyRecord;
}
