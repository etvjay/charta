import type { Signer } from "ethers";
import { grantMandate, revokeMandate, type ChainConfig, type ContractFactory } from "../chain/vault";
import type { ClaimMandate } from "./claims";

/** The vault lists 16 signers per leg. The creator takes one slot, so a deal holds 15 other live recipients. */
export const MAX_LIVE_RECIPIENTS = 15;

export interface SendDeal {
  originator: string;
  expiresAt: number;
  cancelled: boolean;
  remainingBalance: bigint;
}

export type SendCheck = { ok: true; alreadyLive: boolean } | { ok: false; reason: string };

export const SEND_REASONS = {
  notCreator: "Only the deal's creator can send to a new wallet in this version.",
  expired: "This deal has expired, so it cannot send notes.",
  cancelled: "This deal was cancelled, so it cannot send notes.",
  noBalance: "This deal has no balance left to send.",
  limit: `This deal already has ${MAX_LIVE_RECIPIENTS} live recipients. Revoke a recipient who has no unclaimed notes to free a slot.`,
} as const;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether the vault would accept a spend under this mandate now: not revoked, a cap above zero, not past its expiry (the vault
 * refuses only after the expiry second), and covering the leg.
 */
export function isLive(mandate: ClaimMandate, nowSeconds: number, legIndex: number): boolean {
  return (
    !mandate.revoked &&
    mandate.maxAmount > 0n &&
    BigInt(nowSeconds) <= mandate.expiresAt &&
    ((mandate.legMask >> BigInt(legIndex)) & 1n) === 1n
  );
}

/** A new mandate's cap: what the wallet has already spent, plus what is left on the deal. */
export function recipientMandateCap(spentAmount: bigint, remainingBalance: bigint): bigint {
  return spentAmount + remainingBalance;
}

/** The wallets other than the creator whose mandate is live now, each listed once in lowercase. */
export async function liveRecipients({
  creator,
  grants,
  mandateOf,
  nowSeconds,
  legIndex,
}: {
  creator: string;
  /** MandateGranted events for one deal. Only the actors are used. */
  grants: Array<{ actor: string }>;
  mandateOf: (actor: string) => Promise<ClaimMandate>;
  nowSeconds: number;
  legIndex: number;
}): Promise<string[]> {
  const actors = [...new Set(grants.map((g) => g.actor.toLowerCase()))].filter((a) => !sameAddress(a, creator));
  const live = await Promise.all(actors.map(async (actor) => isLive(await mandateOf(actor), nowSeconds, legIndex)));
  return actors.filter((_, i) => live[i]);
}

/** A live recipient, and whether the creator may revoke it now. */
export interface LiveRecipient {
  wallet: string;
  revocable: boolean;
}

/** The live recipients on a deal, each with whether Revoke is offered for it. */
export async function liveRecipientsWithRevoke({
  dealId,
  creator,
  grants,
  mandateOf,
  isCommitmentActive,
  nowSeconds,
  legIndex,
}: {
  dealId: string;
  creator: string;
  grants: Array<{ actor: string }>;
  mandateOf: (actor: string) => Promise<ClaimMandate>;
  isCommitmentActive: (dealId: string, commitment: string) => Promise<boolean>;
  nowSeconds: number;
  legIndex: number;
}): Promise<LiveRecipient[]> {
  const wallets = await liveRecipients({ creator, grants, mandateOf, nowSeconds, legIndex });
  return Promise.all(wallets.map(async (wallet) => ({ wallet, revocable: await revocable({ dealId, wallet, isCommitmentActive }) })));
}

export interface SendCheckInput {
  creator: string;
  dealId: string;
  wallet: string;
  deal: SendDeal;
  /** The MandateGranted events for this deal. Only the actors are used; each one's live state is read with mandateOf. */
  grants: Array<{ actor: string }>;
  mandateOf: (actor: string) => Promise<ClaimMandate>;
  nowSeconds: number;
  legIndex: number;
}

/**
 * Whether the connected wallet may send a note to `wallet` now. The checks run in order, and the first one that fails gives the
 * reason. A wallet that is already live takes no new slot, so a repeat send to it goes through at the limit.
 */
export async function checkSend({ creator, wallet, deal, grants, mandateOf, nowSeconds, legIndex }: SendCheckInput): Promise<SendCheck> {
  if (!sameAddress(creator, deal.originator)) return { ok: false, reason: SEND_REASONS.notCreator };
  if (deal.cancelled) return { ok: false, reason: SEND_REASONS.cancelled };
  if (nowSeconds > deal.expiresAt) return { ok: false, reason: SEND_REASONS.expired };
  if (deal.remainingBalance <= 0n) return { ok: false, reason: SEND_REASONS.noBalance };
  if (isLive(await mandateOf(wallet), nowSeconds, legIndex)) return { ok: true, alreadyLive: true };
  // The creator's own wallet takes no recipient slot, so a send to it is never refused by the limit.
  if (sameAddress(wallet, creator)) return { ok: true, alreadyLive: false };

  const live = await liveRecipients({ creator, grants, mandateOf, nowSeconds, legIndex });
  if (live.length >= MAX_LIVE_RECIPIENTS) return { ok: false, reason: SEND_REASONS.limit };
  return { ok: true, alreadyLive: false };
}

/** Originator only. Gives `wallet` a mandate on one leg, capped at what it has spent plus what is left on the deal. */
export async function grantRecipientMandate({
  signer,
  config,
  dealId,
  legIndex,
  wallet,
  deal,
  mandate,
  expiresAt,
  contractFactory,
}: {
  signer: Signer;
  config: ChainConfig;
  dealId: string;
  legIndex: number;
  wallet: string;
  deal: Pick<SendDeal, "remainingBalance">;
  mandate: Pick<ClaimMandate, "spentAmount">;
  expiresAt: number;
  contractFactory?: ContractFactory;
}): Promise<{ txHash: string }> {
  const cap = recipientMandateCap(mandate.spentAmount, deal.remainingBalance);
  if (cap === 0n) throw new Error("Nothing is left to send on this deal, so no mandate was granted.");
  return grantMandate({
    signer,
    config,
    dealIdBytes32: dealId,
    holder: wallet,
    legIndex,
    maxAmountBaseUnits: cap.toString(),
    expiresAt,
    contractFactory,
  });
}

/** Originator only. Ends `wallet`'s mandate on the deal. Offer it only when `revocable` is true. */
export async function revokeRecipientMandate({
  signer,
  config,
  dealId,
  wallet,
  contractFactory,
}: {
  signer: Signer;
  config: ChainConfig;
  dealId: string;
  wallet: string;
  contractFactory?: ContractFactory;
}): Promise<{ txHash: string }> {
  return revokeMandate({ signer, config, dealIdBytes32: dealId, holder: wallet, contractFactory });
}

/** Commitments sent to each wallet on each deal, kept in memory for this session. Commitments are public, so nothing secret is kept. */
const sends = new Map<string, string[]>();
const sendKey = (dealId: string, wallet: string) => `${dealId.toLowerCase()}:${wallet.toLowerCase()}`;

export function recordSend(dealId: string, wallet: string, commitment: string): void {
  const key = sendKey(dealId, wallet);
  const list = sends.get(key) ?? [];
  if (!list.includes(commitment)) sends.set(key, [...list, commitment]);
}

export function sendRecords(dealId: string, wallet: string): string[] {
  return [...(sends.get(sendKey(dealId, wallet)) ?? [])];
}

export function resetSendRecords(): void {
  sends.clear();
}

/**
 * Whether the creator may revoke this wallet: it was sent notes, and none of them is still unclaimed. A revoke blocks claims
 * until the mandate is granted again, so the page offers Revoke only when no note is waiting.
 */
export async function revocable({
  dealId,
  wallet,
  isCommitmentActive,
}: {
  dealId: string;
  wallet: string;
  isCommitmentActive: (dealId: string, commitment: string) => Promise<boolean>;
}): Promise<boolean> {
  const commitments = sendRecords(dealId, wallet);
  if (commitments.length === 0) return false;
  const active = await Promise.all(commitments.map((c) => isCommitmentActive(dealId, c)));
  return active.every((a) => !a);
}
