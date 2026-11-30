import type { FastifyInstance } from "fastify";
import type { DbClient } from "../db/client.js";

/** Most notes one page holds. A larger limit is refused, not capped. */
export const NOTE_INDEX_MAX_LIMIT = 500;

interface NoteRow {
  deal_id_bytes32: string;
  leg_index: number;
  commitment: string;
  encrypted_note: string;
  block_number: number;
  tx_hash: string;
}

/** Parses a query value that is a whole number of zero or more. Anything else gives null. */
function wholeNumber(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Public, read-only index of the vault's encrypted notes, by block. The notes are public on chain already.
 * The browser checks every note against the chain before it uses one, and scans the chain itself for any block
 * outside [indexedFrom, indexedThrough]. indexedFrom is null until the sync has written a batch.
 */
export function registerChainNoteRoutes(app: FastifyInstance, deps: { db: DbClient }): void {
  const { db } = deps;

  app.get("/v1/chain/encrypted-notes", async (req, reply) => {
    const query = (req.query ?? {}) as Record<string, unknown>;
    const fromBlock = wholeNumber(query.fromBlock);
    if (fromBlock === null) {
      return reply.code(400).send({ error: "fromBlock must be a whole number, 0 or more" });
    }
    const limit = query.limit === undefined ? NOTE_INDEX_MAX_LIMIT : wholeNumber(query.limit);
    if (limit === null || limit < 1 || limit > NOTE_INDEX_MAX_LIMIT) {
      return reply.code(400).send({ error: `limit must be a whole number from 1 to ${NOTE_INDEX_MAX_LIMIT}` });
    }

    // The checkpoint is read before the notes. The sync writes notes and checkpoint in one transaction, so every
    // note up to the checkpoint is visible to the note read that follows.
    const cursor = await db.get<{ last_block: number }>("SELECT last_block FROM chain_sync_cursor WHERE id = 1");
    const state = await db.get<{ indexed_from_block: number | null }>(
      "SELECT indexed_from_block FROM note_index_state WHERE id = 1"
    );
    const rows = await db.query<NoteRow>(
      `SELECT deal_id_bytes32, leg_index, commitment, encrypted_note, block_number, tx_hash
       FROM encrypted_notes
       WHERE block_number IS NOT NULL AND block_number >= ?
       ORDER BY block_number ASC, id ASC
       LIMIT ?`,
      [fromBlock, limit + 1]
    );

    return {
      notes: rows.slice(0, limit).map((r) => ({
        dealId: r.deal_id_bytes32,
        legIndex: Number(r.leg_index),
        commitment: r.commitment,
        encryptedNote: r.encrypted_note,
        blockNumber: Number(r.block_number),
        txHash: r.tx_hash,
      })),
      indexedFrom: state?.indexed_from_block == null ? null : Number(state.indexed_from_block),
      indexedThrough: cursor ? Number(cursor.last_block) : 0,
      hasMore: rows.length > limit,
    };
  });
}
