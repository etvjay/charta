import { concat, getAddress, getBytes, keccak256, toUtf8Bytes } from "ethers";
import { noteCommitment, type Note } from "./notes";

/** Domain strings for the creator's derived salt and secret. Changing either one makes older deals unrecoverable. */
export const CREATOR_SALT_DOMAIN = "Charta creator note salt v1";
export const CREATOR_SECRET_DOMAIN = "Charta creator note secret v1";

function creatorField(domain: string, noteKeyPrivateKey: string, dealId: string): string {
  const digest = BigInt(keccak256(concat([toUtf8Bytes(domain), getBytes(noteKeyPrivateKey), getBytes(dealId)])));
  return (digest >> 8n).toString();
}

/**
 * The salt and secret of a creator's first note. They come from the note key and the deal ID, so a reload can rebuild
 * them. Each is below 2^248, the same size as randomFieldElement.
 */
export function creatorNoteSecrets(noteKeyPrivateKey: string, dealId: string): { salt: string; secret: string } {
  return {
    salt: creatorField(CREATOR_SALT_DOMAIN, noteKeyPrivateKey, dealId),
    secret: creatorField(CREATOR_SECRET_DOMAIN, noteKeyPrivateKey, dealId),
  };
}

export interface FundedDeal {
  dealId: string;
  originator: string;
  dealRoot: string;
  totalFunded: string;
  legCount: number;
}

/** The first note a deal holds when the creator made it with this key, and the commitment that note has. */
function derivedFirstNote(creator: string, noteKeyPrivateKey: string, deal: FundedDeal): { note: Note; commitment: string } {
  const note: Note = {
    dealId: deal.dealId,
    legIndex: 0,
    stealthAddress: getAddress(creator),
    amountBaseUnits: deal.totalFunded,
    ...creatorNoteSecrets(noteKeyPrivateKey, deal.dealId),
  };
  return { note, commitment: noteCommitment(note) };
}

/** This creator's deals from the scan, one entry per deal ID. */
function creatorDeals(creator: string, funded: FundedDeal[]): FundedDeal[] {
  const seen = new Set<string>();
  return funded.filter((deal) => {
    if (deal.originator.toLowerCase() !== creator.toLowerCase() || seen.has(deal.dealId)) return false;
    seen.add(deal.dealId);
    return true;
  });
}

/**
 * Deals this creator made before the change. Their first note has a random secret, so the note key cannot rebuild it
 * and a reload cannot bring it back. Only one-leg deals are checked, because the Transfers page makes only those.
 */
export function creatorDealsWithoutSecrets({ creator, noteKeyPrivateKey, funded }: { creator: string; noteKeyPrivateKey: string | string[]; funded: FundedDeal[] }): string[] {
  const keys = Array.isArray(noteKeyPrivateKey) ? noteKeyPrivateKey : [noteKeyPrivateKey];
  return creatorDeals(creator, funded)
    .filter((deal) => deal.legCount === 1 && !keys.some((k) => derivedFirstNote(creator, k, deal).commitment.toLowerCase() === deal.dealRoot.toLowerCase()))
    .map((deal) => deal.dealId);
}

/**
 * Rebuilds the first note of each deal this creator funded with the key. A deal whose commitment does not match its deal
 * root was made before the change, so it is skipped without a vault read. A note the vault no longer lists as active was
 * split or withdrawn, so it is skipped too.
 */
export async function recoverCreatorNotes({
  creator,
  noteKeyPrivateKey,
  funded,
  vault,
  alreadyActive = [],
}: {
  creator: string;
  /** The current key first, then any legacy keys. A deal is rebuilt with the key that made it. */
  noteKeyPrivateKey: string | string[];
  funded: FundedDeal[];
  vault: { isCommitmentActive(dealId: string, commitment: string): Promise<boolean> };
  /** Commitments the scan just checked as active. A rebuilt note with one of these needs no second vault read. */
  alreadyActive?: Iterable<string>;
}): Promise<Note[]> {
  const notes: Note[] = [];
  const verified = new Set([...alreadyActive].map((c) => c.toLowerCase()));
  const keys = Array.isArray(noteKeyPrivateKey) ? noteKeyPrivateKey : [noteKeyPrivateKey];
  for (const deal of creatorDeals(creator, funded)) {
    const match = keys.map((k) => derivedFirstNote(creator, k, deal)).find((d) => d.commitment.toLowerCase() === deal.dealRoot.toLowerCase());
    if (!match) continue;
    if (verified.has(match.commitment.toLowerCase()) || (await vault.isCommitmentActive(deal.dealId, match.commitment))) notes.push(match.note);
  }
  return notes;
}
