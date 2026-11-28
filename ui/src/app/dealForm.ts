import type { CreateDealInput } from "../api/client";

export interface LegForm {
  title: string;
  supplier: string;
  spendingKey: string;
  amount: string;
  approvers: string;
  approvalsNeeded: string;
  terms: string;
}

export interface DealForm {
  dealId: string;
  expiresInDays: string;
  legs: LegForm[];
}

export const emptyLeg = (): LegForm => ({ title: "", supplier: "", spendingKey: "", amount: "", approvers: "", approvalsNeeded: "1", terms: "" });

export function emptyForm(nowMs: number): DealForm {
  return { dealId: `PO-${new Date(nowMs).toISOString().slice(0, 10)}-001`, expiresInDays: "7", legs: [emptyLeg()] };
}

/** Decimal QUSDC string to 6-decimal base units, or null if it is not a positive amount with at most 6 decimals. */
export function toBaseUnits(amount: string): string | null {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount.trim());
  if (!m) return null;
  const units = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
  return units > 0n ? units.toString() : null;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function buildDeal(form: DealForm, nowMs: number): { deal?: CreateDealInput; error?: string } {
  const dealId = form.dealId.trim();
  if (!dealId) return { error: "Enter a deal ID." };
  const days = Number(form.expiresInDays);
  if (!Number.isFinite(days) || days <= 0) return { error: "Expiry must be a number of days above zero." };
  if (form.legs.length === 0) return { error: "Add at least one leg." };
  const legs: CreateDealInput["legs"] = [];
  for (const [i, l] of form.legs.entries()) {
    const n = i + 1;
    const supplier = l.supplier.trim();
    if (!l.title.trim()) return { error: `Leg ${n}: enter a title.` };
    if (!ADDRESS.test(supplier)) return { error: `Leg ${n}: the supplier wallet must be a 0x address.` };
    if (!/^0x(04)?[0-9a-fA-F]{128}$/.test(l.spendingKey.trim())) return { error: `Leg ${n}: the spending key must be an uncompressed public key.` };
    const amountBaseUnits = toBaseUnits(l.amount);
    if (!amountBaseUnits) return { error: `Leg ${n}: the amount must be above zero, with at most 6 decimals.` };
    const approverAddresses = l.approvers.split(/[\s,]+/).filter(Boolean);
    if (approverAddresses.some((a) => !ADDRESS.test(a))) return { error: `Leg ${n}: every approver must be a 0x address.` };
    const approvalThreshold = Number(l.approvalsNeeded);
    if (!Number.isInteger(approvalThreshold) || approvalThreshold < 1 || approvalThreshold > Math.max(approverAddresses.length, 1))
      return { error: `Leg ${n}: approvals needed must be between 1 and the number of approvers.` };
    const terms: Record<string, string> = {};
    for (const line of l.terms.split("\n").map((x) => x.trim()).filter(Boolean)) {
      const at = line.indexOf(":");
      if (at < 1) return { error: `Leg ${n}: write each term as "name: value".` };
      terms[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    legs.push({
      legIndex: i,
      title: l.title.trim(),
      actorAddress: supplier,
      actorSpendingPubKey: l.spendingKey.trim(),
      observerAddresses: [],
      amountBaseUnits,
      approvalThreshold,
      approverAddresses,
      terms,
      redactedFieldsForActor: [],
      redactedFieldsForObserver: [],
    } as CreateDealInput["legs"][number]);
  }
  return { deal: { dealId, expiresAt: Math.floor(nowMs / 1000) + Math.round(days * 86400), legs } };
}
