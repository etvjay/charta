import { createHash, randomBytes } from "node:crypto";
import type { DbClient } from "../db/client.js";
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

/** Same actor (addresses compare case-insensitively) and same QIE ID. */
function sameBinding(row: { actor_address: string; qie_id: string }, identity: ApiKeyIdentity): boolean {
  return row.actor_address.toLowerCase() === identity.actorAddress.toLowerCase() && row.qie_id === identity.qieId;
}

export class ApiKeyService {
  constructor(private readonly db: DbClient) {}

  /**
   * Makes the boot_ rows follow the configured bootstrap keys. Configured keys are inserted when
   * missing (ORG_ADMIN). A boot_ row whose key is no longer configured is revoked, and every boot_
   * row is revoked when the config is empty. Revocation is sticky: a revoked row is never re-enabled.
   * Issued keys (key_ prefix) are never touched.
   */
  async bootstrapKeys(bootstrapKeys: Record<string, ApiKeyIdentity> = {}): Promise<void> {
    const configuredHashes = new Set<string>();
    for (const [rawKey, identity] of Object.entries(bootstrapKeys)) {
      const keyHash = hashApiKey(rawKey);
      configuredHashes.add(keyHash);
      const existing = await this.db.get<{ key_id: string; actor_address: string; qie_id: string }>(
        "SELECT key_id, actor_address, qie_id FROM api_keys WHERE key_hash = ?",
        [keyHash]
      );
      if (existing && !sameBinding(existing, identity)) {
        // The row keeps the binding it was created with. Changing it in place would move an
        // existing secret to another actor, so the operator must revoke the key and issue a new one.
        throw new Error(
          `Bootstrap key ${existing.key_id} is already bound to a different actor or QIE ID. Revoke that key and issue a new one.`
        );
      }
      if (!existing) {
        await this.db.run(
          `INSERT INTO api_keys (key_id, key_hash, actor_address, qie_id, role, revoked, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT DO NOTHING`,
          [
            `boot_${keyHash.slice(0, 12)}`,
            keyHash,
            identity.actorAddress,
            identity.qieId,
            "ORG_ADMIN",
            new Date().toISOString(),
          ]
        );
      }
    }

    const activeBootRows = await this.db.query<{ key_hash: string }>(
      "SELECT key_hash FROM api_keys WHERE SUBSTR(key_id, 1, 5) = 'boot_' AND revoked = 0"
    );
    for (const row of activeBootRows) {
      if (!configuredHashes.has(row.key_hash)) {
        await this.db.run(
          "UPDATE api_keys SET revoked = 1 WHERE key_hash = ? AND SUBSTR(key_id, 1, 5) = 'boot_'",
          [row.key_hash]
        );
      }
    }
  }

  async issueKey(
    actorAddress: string,
    qieId: string,
    role: OrgRole
  ): Promise<{ keyId: string; rawApiKey: string; role: OrgRole }> {
    const keyId = `key_${randomBytes(6).toString("hex")}`;
    const rawApiKey = `qie_live_${randomBytes(24).toString("hex")}`;
    const keyHash = hashApiKey(rawApiKey);

    await this.db.run(
      `INSERT INTO api_keys (key_id, key_hash, actor_address, qie_id, role, revoked, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
      [keyId, keyHash, actorAddress, qieId, role, new Date().toISOString()]
    );

    return { keyId, rawApiKey, role };
  }

  async revokeKey(keyId: string, requesterAddress: string): Promise<boolean> {
    const row = await this.db.get<{ actor_address: string }>(
      "SELECT actor_address FROM api_keys WHERE key_id = ?",
      [keyId]
    );
    if (!row || row.actor_address.toLowerCase() !== requesterAddress.toLowerCase()) {
      return false;
    }
    await this.db.run("UPDATE api_keys SET revoked = 1 WHERE key_id = ?", [keyId]);
    return true;
  }

  async resolveKey(rawKey: string): Promise<ManagedApiKey | null> {
    const keyHash = hashApiKey(rawKey);
    const row = await this.db.get<{
      key_id: string;
      actor_address: string;
      qie_id: string;
      role: OrgRole;
      revoked: number;
      created_at: string;
    }>(
      `SELECT key_id, actor_address, qie_id, role, revoked, created_at
       FROM api_keys WHERE key_hash = ?`,
      [keyHash]
    );

    if (!row || Number(row.revoked) === 1) return null;
    return {
      keyId: row.key_id,
      actorAddress: row.actor_address,
      qieId: row.qie_id,
      role: row.role,
      revoked: false,
      createdAt: row.created_at,
    };
  }

  async listKeysForActor(actorAddress: string): Promise<Omit<ManagedApiKey, "actorAddress">[]> {
    const rows = await this.db.query<{
      key_id: string;
      qie_id: string;
      role: OrgRole;
      revoked: number;
      created_at: string;
    }>(
      `SELECT key_id, qie_id, role, revoked, created_at
       FROM api_keys WHERE LOWER(actor_address) = LOWER(?)`,
      [actorAddress]
    );

    return rows.map((r) => ({
      keyId: r.key_id,
      qieId: r.qie_id,
      role: r.role,
      revoked: Number(r.revoked) === 1,
      createdAt: r.created_at,
    }));
  }
}
