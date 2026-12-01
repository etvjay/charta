import type { ScopedLeg } from "../api/client";
import { openSealedTerms, sealLegTerms, type SealedTerms } from "../transfers/seal";

export const SEALED_TITLE = "sealed";

interface LegDraft {
  legIndex: number;
  title: string;
  actorAddress: string;
  approverAddresses?: string[];
  observerAddresses?: string[];
  terms?: Record<string, string>;
  redactedFieldsForActor?: string[];
  redactedFieldsForObserver?: string[];
  [key: string]: unknown;
}

/**
 * Replaces each leg's title and terms with sealed ciphertext for the roles on that leg. The operator then stores
 * no readable title or terms. Throws when a role has no published note key, so nothing is sent half sealed.
 */
export async function sealDeal<T extends { dealId: string; legs: unknown[] }>(
  input: T,
  originator: { address: string; noteKey: string },
  noteKeyFor: (wallet: string) => Promise<string | null>
): Promise<T> {
  const known = new Map<string, string>([[originator.address.toLowerCase(), originator.noteKey.toLowerCase()]]);
  const keyOf = async (wallet: string) => {
    const lower = wallet.toLowerCase();
    const have = known.get(lower);
    if (have) return have;
    const key = await noteKeyFor(wallet);
    if (!key) throw new Error(`${wallet} has not published a note key, so its terms cannot be sealed. Ask them to create and publish one on the Transfers page.`);
    known.set(lower, key);
    return key;
  };
  const legs: unknown[] = [];
  for (const raw of input.legs) {
    const leg = raw as LegDraft;
    const approvers = leg.approverAddresses ?? [];
    const observers = leg.observerAddresses ?? [];
    const noteKeys: Record<string, string> = {};
    for (const who of new Set([originator.address, leg.actorAddress, ...approvers, ...observers].map((a) => a.toLowerCase()))) {
      noteKeys[who] = await keyOf(who);
    }
    const sealedTerms = await sealLegTerms({
      dealId: input.dealId,
      legIndex: leg.legIndex,
      originator: originator.address,
      actor: leg.actorAddress,
      observers,
      approvers,
      title: leg.title,
      terms: leg.terms ?? {},
      redactedFieldsForActor: leg.redactedFieldsForActor ?? [],
      redactedFieldsForObserver: leg.redactedFieldsForObserver ?? [],
      noteKeys,
    });
    legs.push({ ...leg, title: SEALED_TITLE, terms: {}, sealedTerms });
  }
  return { ...input, legs };
}

export type OpenedLeg =
  | { state: "plain" }
  | { state: "locked" }
  | { state: "failed" }
  | { state: "open"; title?: string; terms: Record<string, string> };

/** Opens a leg's sealed terms with any key in the ring. Legacy plaintext legs return "plain". */
export async function openLeg(leg: ScopedLeg, dealId: string, address: string, ring: string[]): Promise<OpenedLeg> {
  const sealed = leg.sealedTerms as SealedTerms | undefined;
  if (!sealed) return { state: "plain" };
  if (ring.length === 0) return { state: "locked" };
  for (const key of ring) {
    try {
      const out = await openSealedTerms(sealed, { dealId, legIndex: leg.legIndex, address, noteKeyPrivateKey: key });
      return { state: "open", ...out };
    } catch {
      /* try the next key */
    }
  }
  return { state: "failed" };
}
