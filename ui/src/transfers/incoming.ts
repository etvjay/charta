import { getAddress } from "ethers";
import { decryptNote, noteCommitment, noteNullifier, type Note } from "./notes";

/** A note event from the vault, as the scan decodes it. */
export interface IncomingEvent {
  dealId: string;
  legIndex: number;
  commitment: string;
  encryptedNote: string;
  blockNumber: number;
  txHash: string;
}

/** The vault reads that show whether a note can still be claimed. */
export interface NoteStatusReader {
  isCommitmentActive(dealId: string, commitment: string): Promise<boolean>;
  isNullifierSpent(nullifier: string): Promise<boolean>;
}

export interface IncomingNote {
  note: Note;
  commitment: string;
  nullifier: string;
  blockNumber: number;
  txHash: string;
}

interface OpenedNote {
  note: Note;
  commitment: string;
  nullifier: string;
}

/**
 * Decrypts an event's note and checks it against the event and the wallet. Null means skip.
 * Most envelopes are for other keys, so a failed decryption is not an error.
 */
async function openEvent(event: IncomingEvent, owner: string, noteKeyPrivateKey: string): Promise<OpenedNote | null> {
  try {
    const note = await decryptNote(noteKeyPrivateKey, event.encryptedNote);
    if (note.dealId.toLowerCase() !== event.dealId.toLowerCase()) return null;
    if (note.legIndex !== event.legIndex) return null;
    if (!note.secret) return null;
    if (getAddress(note.stealthAddress) !== owner) return null;
    const commitment = noteCommitment(note);
    if (commitment !== event.commitment.toLowerCase()) return null;
    return { note, commitment, nullifier: noteNullifier(commitment, note.secret) };
  } catch {
    return null;
  }
}

/**
 * The notes in these vault events that this wallet can claim with this note key: decrypted by the key,
 * addressed to the wallet, matching the event's commitment, active, and unspent. Results keep event order.
 * A failed vault read throws, so the caller can report a gap instead of an empty list.
 */
export async function findIncomingNotes({
  wallet,
  noteKeyPrivateKey,
  events,
  vault,
}: {
  wallet: string;
  noteKeyPrivateKey: string;
  events: IncomingEvent[];
  vault: NoteStatusReader;
}): Promise<IncomingNote[]> {
  const owner = getAddress(wallet);
  const found: IncomingNote[] = [];
  for (const event of events) {
    const opened = await openEvent(event, owner, noteKeyPrivateKey);
    if (!opened) continue;
    if (!(await vault.isCommitmentActive(event.dealId, opened.commitment))) continue;
    if (await vault.isNullifierSpent(opened.nullifier)) continue;
    found.push({
      note: opened.note,
      commitment: opened.commitment,
      nullifier: opened.nullifier,
      blockNumber: event.blockNumber,
      txHash: event.txHash,
    });
  }
  return found;
}
