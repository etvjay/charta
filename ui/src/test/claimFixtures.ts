import { vi } from "vitest";
import { Interface, SigningKey, Wallet, type Log } from "ethers";
import type { ClaimDeal, ClaimMandate, ClaimReader } from "../transfers/claims";
import type { NoteIndex } from "../transfers/indexClient";
import { encryptNote, noteCommitment, type NotePayload } from "../transfers/notes";
import { VAULT_READ_ABI } from "../transfers/vaultRead";
import { comparePublishedKey, type PublishedKeyCheck } from "../transfers/registry";

// Test keys only. None of these hold funds.
export const NOTE_PK = "0x" + "71".repeat(32);
export const NOTE_PUB = new SigningKey(NOTE_PK).compressedPublicKey;
export const WALLET = new Wallet("0x" + "61".repeat(32)).address;
export const OTHER_WALLET = new Wallet("0x" + "62".repeat(32)).address;
export const VAULT = "0x" + "5a".repeat(20);
export const DEAL_ID = "0x" + "12".repeat(32);
/** A fixed clock, in seconds. The deals and grants in these fixtures run well past it. */
export const NOW = 1800000000;

const iface = new Interface(VAULT_READ_ABI);

export function payloadFor(over: Partial<NotePayload> = {}): NotePayload {
  return { dealId: DEAL_ID, legIndex: 0, stealthAddress: WALLET, amountBaseUnits: "6000000", salt: "111", secret: "222", ...over };
}

/** The log the vault emits for a note. The envelope is encrypted to `publicKey`. */
export async function noteLog(note: NotePayload, blockNumber: number, publicKey = NOTE_PUB): Promise<Log> {
  const encryptedNote = await encryptNote(publicKey, note);
  const { topics, data } = iface.encodeEventLog("EncryptedNoteCreated", [note.dealId, note.legIndex, noteCommitment(note), encryptedNote]);
  return { topics, data, blockNumber, transactionHash: "0x" + blockNumber.toString(16).padStart(64, "0") } as unknown as Log;
}

/** The log the vault emits when it grants `actor` a mandate on DEAL_ID: leg 0, a cap of 50 QUSDC. */
export function grantLog(actor: string, blockNumber: number): Log {
  const { topics, data } = iface.encodeEventLog("MandateGranted", [DEAL_ID, actor, 1n, 50_000_000n, 1900000000]);
  return { topics, data, blockNumber, transactionHash: "0x" + blockNumber.toString(16).padStart(64, "0") } as unknown as Log;
}

/** The log the vault emits when it funds DEAL_ID. `originator` is the wallet that made the deal. */
export function fundedLog(originator: string, blockNumber: number): Log {
  const { topics, data } = iface.encodeEventLog("DealFunded", [DEAL_ID, originator, "0x" + "dd".repeat(32), 6_000_000n, 1, 1900000000]);
  return { topics, data, blockNumber, transactionHash: "0x" + blockNumber.toString(16).padStart(64, "0") } as unknown as Log;
}

export interface FakeVault {
  head: number;
  logs: Log[];
  /** getLogs rejects for a range that starts at one of these blocks. */
  failFrom: Set<number>;
  active: Set<string>;
  spent: Set<string>;
  revoked: boolean;
  /** Overrides for the deal. By default this test's wallet is the originator, with 50 QUSDC left. */
  deal?: Partial<ClaimDeal>;
  /** Overrides for one actor's mandate, keyed by lowercase address. */
  mandates?: Record<string, Partial<ClaimMandate>>;
  /** The key the registry shows for this wallet. Unset or null: none published. */
  publishedKey?: string | null;
  /** Makes the registry read fail, as a dropped connection does. */
  keyCheckFails?: boolean;
  /** Makes the registry read never finish, so the check stays pending. */
  keyCheckHangs?: boolean;
  /** Each derived key the page checked against the registry, in order. */
  checkedKeys?: string[];
  /** What the note index returns. Unset or null: no index, so every block is read from the chain. */
  index?: NoteIndex | null;
}

/** A vault stand-in. Tests change the state between refreshes to move the head, notes, and grants. */
export function fakeClaimReader(init: FakeVault) {
  const state = init;
  const getLogs = vi.fn(async (filter: { fromBlock: number; toBlock: number; topics?: unknown[] }) => {
    if (state.failFrom.has(filter.fromBlock)) throw new Error("rpc unavailable");
    // A scan asks for its topics as a list in topic 0. An absent list matches every log.
    const wanted = Array.isArray(filter.topics?.[0]) ? (filter.topics?.[0] as string[]) : undefined;
    return state.logs.filter(
      (log) => log.blockNumber >= filter.fromBlock && log.blockNumber <= filter.toBlock && (!wanted || wanted.includes(log.topics[0]))
    );
  });
  const reader: ClaimReader = {
    head: async () => state.head,
    getLogs,
    isCommitmentActive: async (_dealId, commitment) => state.active.has(commitment),
    isNullifierSpent: async (nullifier) => state.spent.has(nullifier),
    noteIndex: async () => state.index ?? null,
    getDeal: async (): Promise<ClaimDeal> => ({
      originator: WALLET,
      remainingBalance: 50_000_000n,
      expiresAt: 1900000000,
      cancelled: false,
      ...state.deal,
    }),
    getMandate: async (_dealId, actor): Promise<ClaimMandate> => ({
      legMask: 1n,
      maxAmount: 50_000_000n,
      spentAmount: 0n,
      expiresAt: 1900000000n,
      revoked: state.revoked,
      ...state.mandates?.[actor.toLowerCase()],
    }),
    publishedKeyCheck: async (_wallet, derivedPublicKey): Promise<PublishedKeyCheck> => {
      state.checkedKeys?.push(derivedPublicKey);
      if (state.keyCheckFails) throw new Error("rpc unavailable");
      if (state.keyCheckHangs) return new Promise<PublishedKeyCheck>(() => {});
      return comparePublishedKey(state.publishedKey ?? null, derivedPublicKey);
    },
  };
  return { reader, getLogs, state };
}
