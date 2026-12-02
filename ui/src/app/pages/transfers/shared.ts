import { NOT_A_CARD, parseCard } from "../../../transfers/card";
import { type ClaimScan } from "../../../transfers/claims";
import { parseNoteKey } from "../../../transfers/registry";
import type { Step } from "../../../transfers/chain";

export const STEP_TEXT: Record<Step, string> = {
  approve: "Approve QUSDC in your wallet",
  create: "Fund the deal in your wallet",
  mandate: "Grant the right to move the note, in your wallet",
  encrypt: "Encrypting the new notes",
  "approve-transfer": "Approve this transfer in your wallet",
  prove: "Making the proof in this page. This takes about half a minute.",
  send: "Send the transfer in your wallet",
  publish: "Publish your note key in your wallet",
};

/** A recipient card, once it has been read. */
export interface Card {
  wallet: string;
  publicKey: string;
}

/** The card in the field, or the reason it is not one. An empty field has neither. */
export function readCardField(text: string): { card: Card | null; error: string } {
  if (!text.trim()) return { card: null, error: "" };
  try {
    return { card: parseCard(text), error: "" };
  } catch (err) {
    return { card: null, error: err instanceof Error ? err.message : NOT_A_CARD };
  }
}

/** The MandateGranted events for one deal, from the last scan on this chain. */
export function grantsOf(scan: ClaimScan | null, chainId: number, dealId: string): Array<{ actor: string }> {
  if (!scan || scan.chainId !== chainId) return [];
  return scan.grants.filter((g) => g.dealId.toLowerCase() === dealId.toLowerCase());
}

/** The note key in the field, or the reason it is not one. An empty field has neither. */
export function readKeyField(text: string): { key: string | null; error: string } {
  if (!text.trim()) return { key: null, error: "" };
  try {
    return { key: parseNoteKey(text), error: "" };
  } catch (err) {
    return { key: null, error: err instanceof Error ? err.message : "Paste the 33-byte note key, starting 0x02 or 0x03." };
  }
}

/** A note key typed into the field, with the wallet the chain published for it. `wallet` is null when none has. */
export interface KeyLookup {
  key: string;
  wallet: string | null;
  error: string;
}

export const NO_NOTE_KEY_FOR_WALLET = "This wallet has not published a note key yet. Ask them to open Transfers, Your key, and press Publish note key once.";
export const NOT_PUBLISHED = "No wallet is published for this key. Ask the recipient to publish their key first.";
/** Shown where the registry could not be read. Claims wait for a read that works, and Refresh tries again. */
export const REGISTRY_UNREADABLE = "Could not read the note key registry. Try again.";
export const KEY_DIFFERS = "Your published note key differs from the key this wallet derives now. Claims are blocked for notes sent to the published key.";
export const NO_KEY_PUBLISHED = "No note key is published for this wallet yet. Publish it so senders can pay your wallet address.";
export const REPUBLISH_WARNING =
  "This wallet already publishes a different note key. Notes sent to the old key stay unreadable after you publish the new one.";
