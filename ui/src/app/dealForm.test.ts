import { describe, expect, it } from "vitest";
import { buildDeal, emptyForm, toBaseUnits, type DealForm } from "./dealForm";

const KEY = "0x04" + "ab".repeat(64);
const A = "0x" + "11".repeat(20);
const B = "0x" + "22".repeat(20);

function filled(): DealForm {
  const f = emptyForm(1800000000000);
  f.legs[0] = { title: "Pallets", supplier: A, spendingKey: KEY, amount: "42.5", approvers: B, approvalsNeeded: "1", terms: "Incoterms: FOB\nPort: Rotterdam" };
  return f;
}

describe("toBaseUnits", () => {
  it("converts decimals to 6-decimal units", () => {
    expect(toBaseUnits("42")).toBe("42000000");
    expect(toBaseUnits("0.05")).toBe("50000");
    expect(toBaseUnits("1.234567")).toBe("1234567");
  });
  it("rejects zero, negatives, junk, and more than 6 decimals", () => {
    for (const bad of ["0", "-1", "abc", "1.2345678", "", "1e3"]) expect(toBaseUnits(bad)).toBeNull();
  });
});

describe("buildDeal", () => {
  it("builds a create payload from the form", () => {
    const { deal, error } = buildDeal(filled(), 1800000000000);
    expect(error).toBeUndefined();
    expect(deal).toMatchObject({ dealId: "PO-2027-01-15-001", expiresAt: 1800000000 + 7 * 86400 });
    expect(deal!.legs[0]).toMatchObject({
      legIndex: 0, title: "Pallets", actorAddress: A, actorSpendingPubKey: KEY, amountBaseUnits: "42500000",
      approvalThreshold: 1, approverAddresses: [B], terms: { Incoterms: "FOB", Port: "Rotterdam" },
    });
  });
  it.each([
    ["supplier", (f: DealForm) => (f.legs[0].supplier = "0x12")],
    ["spending key", (f: DealForm) => (f.legs[0].spendingKey = "0x04")],
    ["amount", (f: DealForm) => (f.legs[0].amount = "0")],
    ["approvals needed", (f: DealForm) => (f.legs[0].approvalsNeeded = "2")],
    ["term", (f: DealForm) => (f.legs[0].terms = "no colon")],
    ["deal ID", (f: DealForm) => (f.dealId = " ")],
  ])("rejects a bad %s", (_n, mutate) => {
    const f = filled();
    mutate(f);
    const out = buildDeal(f, 1800000000000);
    expect(out.deal).toBeUndefined();
    expect(out.error).toBeTruthy();
  });
});
