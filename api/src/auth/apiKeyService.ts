import { createHash, randomBytes } from "node:crypto";
import type { SqliteDb } from "../db/sqlite.js";
import type { ApiKeyIdentity } from "../domain/types.js";

export type OrgRole = "ORG_ADMIN" | "OPERATOR" | "AUDITOR" | "ERP_SERVICE";

export interface ManagedApiKey extends ApiKeyIdentity {
  keyId: string;
  role: OrgRole;
  revoked: boolean;
  createdAt: string;
}

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export class ApiKeyService {
  constructor(
    private readonly db: SqliteDb,
    bootstrapKeys: Record<string, ApiKeyIdentity> = {}
  ) {
    for (const [rawKey, identity] of Object.entries(bootstrapKeys)) {
      const keyHash = hashApiKey(rawKey);
      const existing = this.db
        .prepare("SELECT key_id FROM api_keys WHERE key_hash = ?")
        .get(keyHash) as { key_id: string } | undefined;
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO api_keys (key_id, key_hash, actor_address, qie_id, role, revoked, created_at)
             VALUES (?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            `boot_${keyHash.slice(0, 12)}`,
            keyHash,
            identity.actorAddress,
            identity.qieId,
            "ORG_ADMIN",
            new Date().toISOString()
          );
      }
    }
  }

  issueKey(actorAddress: string, qieId: string, role: OrgRole): {
    keyId: string;
    rawApiKey: string;
    role: OrgRole;
  } {
    const keyId = `key_${randomBytes(6).toString("hex")}`;
    const rawApiKey = `qie_live_${randomBytes(24).toString("hex")}`;
    const keyHash = hashApiKey(rawApiKey);

    this.db
      .prepare(
        `INSERT INTO api_keys (key_id, key_hash, actor_address, qie_id, role, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .run(keyId, keyHash, actorAddress, qieId, role, new Date().toISOString());

    return { keyId, rawApiKey, role };
  }

  revokeKey(keyId: string, requesterAddress: string): boolean {
    const row = this.db
      .prepare("SELECT actor_address FROM api_keys WHERE key_id = ?")
      .get(keyId) as { actor_address: string } | undefined;
    if (!row || row.actor_address.toLowerCase() !== requesterAddress.toLowerCase()) {
      return false;
    }
    this.db.prepare("UPDATE api_keys SET revoked = 1 WHERE key_id = ?").run(keyId);
    return true;
  }

  resolveKey(rawKey: string): ManagedApiKey | null {
    const keyHash = hashApiKey(rawKey);
    const row = this.db
      .prepare(
        `SELECT key_id, actor_address, qie_id, role, revoked, created_at
         FROM api_keys WHERE key_hash = ?`
      )
      .get(keyHash) as
      | {
          key_id: string;
          actor_address: string;
          qie_id: string;
          role: OrgRole;
          revoked: number;
          created_at: string;
        }
      | undefined;

    if (!row || row.revoked === 1) return null;
    return {
      keyId: row.key_id,
      actorAddress: row.actor_address,
      qieId: row.qie_id,
      role: row.role,
      revoked: row.revoked === 1,
      createdAt: row.created_at,
    };
  }

  listKeysForActor(actorAddress: string): Omit<ManagedApiKey, "actorAddress">[] {
    const rows = this.db
      .prepare(
        `SELECT key_id, qie_id, role, revoked, created_at
         FROM api_keys WHERE LOWER(actor_address) = LOWER(?)`
      )
      .all(actorAddress) as {
      key_id: string;
      qie_id: string;
      role: OrgRole;
      revoked: number;
      created_at: string;
    }[];

    return rows.map((r) => ({
      keyId: r.key_id,
      qieId: r.qie_id,
      role: r.role,
      revoked: r.revoked === 1,
      createdAt: r.created_at,
    }));
  }
}
