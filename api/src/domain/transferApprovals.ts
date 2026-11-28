import type { TransferApproval } from "./types.js";

/**
 * Per-transfer approvals of one leg. A stored leg without transferApprovals (legacy row) reads as empty.
 * Entries keep first-approval order. Signers are compared case-insensitively.
 */
export function readTransferApprovals(leg: { transferApprovals?: TransferApproval[] }): TransferApproval[] {
  return (leg.transferApprovals ?? []).map((t) => ({
    transferDigest: t.transferDigest,
    approvedBy: [...t.approvedBy],
    ...(t.approvedByCount !== undefined ? { approvedByCount: t.approvedByCount } : {}),
  }));
}

/** Records one signer's approval of one transfer digest. Returns false when that signer already approved it. */
export function addTransferApproval(list: TransferApproval[], transferDigest: string, signer: string): boolean {
  const digest = transferDigest.toLowerCase();
  const who = signer.toLowerCase();
  let entry = list.find((t) => t.transferDigest.toLowerCase() === digest);
  if (entry && entry.approvedBy.some((a) => a.toLowerCase() === who)) return false;
  if (!entry) {
    entry = { transferDigest, approvedBy: [] };
    list.push(entry);
  }
  entry.approvedBy.push(signer);
  return true;
}

/**
 * Removes one signer's approval of one transfer digest. Other digests and other signers are untouched.
 * An entry with no approvers left is dropped, so undoing an approval restores the prior state.
 */
export function removeTransferApproval(list: TransferApproval[], transferDigest: string, signer: string): void {
  const digest = transferDigest.toLowerCase();
  const who = signer.toLowerCase();
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (entry.transferDigest.toLowerCase() !== digest) continue;
    entry.approvedBy = entry.approvedBy.filter((a) => a.toLowerCase() !== who);
    if (entry.approvedBy.length === 0) list.splice(i, 1);
  }
}
