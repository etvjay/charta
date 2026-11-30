import { describe, it, expect } from "vitest";
import { Interface, keccak256, toUtf8Bytes } from "ethers";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { ChainSyncService } from "../src/services/chainSyncService.js";
import { pollVaultEvents, VAULT_ABI } from "../src/adapters/evmRelayerAdapter.js";
import { testDbConfig } from "./helpers/db.js";

const VAULT = "0x" + "ee".repeat(20);
const DEAL = "0x" + "ab".repeat(32);
const TX = "0x" + "d4".repeat(32);
const COMMIT_A = "0x" + "c1".repeat(32);
const COMMIT_B = "0x" + "c2".repeat(32);
const iface = new Interface(VAULT_ABI);
const hashAt = (n: number) => keccak256(toUtf8Bytes("chain:" + n));

function noteLog(blockNumber: number, commitment: string) {
  const { topics, data } = iface.encodeEventLog(iface.getEvent("EncryptedNoteCreated")!, [DEAL, 0, commitment, "0x0102"]);
  return { address: VAULT, topics, data, transactionHash: TX, blockNumber, blockHash: hashAt(blockNumber), index: 0 };
}

function fakeProvider(head: number, logs: ReturnType<typeof noteLog>[]) {
  return {
    getBlockNumber: async () => head,
    getBlock: async (n: number) => (n <= head ? { hash: hashAt(n) } : null),
    getLogs: async (f: { fromBlock: number; toBlock: number }) =>
      logs.filter((l) => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock),
  };
}

const stateReader = { getLegThreshold: async () => 1, getTransferApprovalCount: async () => 0 };

describe("chain sync stores the block number of each encrypted note", () => {
  it("writes the log's block number and the index start on the first pass", async () => {
    const db: DbClient = await createDbClient(await testDbConfig());
    await runMigrations(db);
    try {
      const sync = new ChainSyncService(db);
      await pollVaultEvents("unused", VAULT, sync, { provider: fakeProvider(20, [noteLog(7, COMMIT_A)]), confirmations: 0, stateReader });
      const row = await db.get<{ block_number: number }>("SELECT block_number FROM encrypted_notes WHERE commitment = ?", [COMMIT_A]);
      expect(Number(row?.block_number)).toBe(7);
      const state = await db.get<{ indexed_from_block: number }>("SELECT indexed_from_block FROM note_index_state WHERE id = 1");
      expect(Number(state?.indexed_from_block)).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("stores notes from a later pass with their own block numbers and keeps the index start", async () => {
    const db: DbClient = await createDbClient(await testDbConfig());
    await runMigrations(db);
    try {
      const sync = new ChainSyncService(db);
      const logs = [noteLog(7, COMMIT_A)];
      await pollVaultEvents("unused", VAULT, sync, { provider: fakeProvider(20, logs), confirmations: 0, stateReader });
      logs.push(noteLog(25, COMMIT_B));
      await pollVaultEvents("unused", VAULT, sync, { provider: fakeProvider(30, logs), confirmations: 0, stateReader });
      const rows = await db.query<{ commitment: string; block_number: number }>(
        "SELECT commitment, block_number FROM encrypted_notes ORDER BY block_number"
      );
      expect(rows.map((r) => [r.commitment, Number(r.block_number)])).toEqual([
        [COMMIT_A, 7],
        [COMMIT_B, 25],
      ]);
      const state = await db.get<{ indexed_from_block: number }>("SELECT indexed_from_block FROM note_index_state WHERE id = 1");
      expect(Number(state?.indexed_from_block)).toBe(0);
    } finally {
      await db.close();
    }
  });
});
