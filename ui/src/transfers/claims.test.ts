// @vitest-environment node
import { describe, expect, it } from "vitest";
import { claimStatus, refreshClaims, splitOwnNotes, type ClaimRow, type ClaimScan } from "./claims";
import { noteCommitment, noteNullifier } from "./notes";
import { DEAL_ID, NOTE_PK, NOW, OTHER_WALLET, VAULT, WALLET, fakeClaimReader, fundedLog, grantLog, noteLog, payloadFor } from "../test/claimFixtures";

const note = payloadFor();
const live = {
  note,
  wallet: WALLET,
  deal: { expiresAt: NOW + 86_400, cancelled: false },
  mandate: { legMask: 1n, maxAmount: 6_000_000n, spentAmount: 0n, expiresAt: BigInt(NOW + 86_400), revoked: false },
  nowSeconds: NOW,
};

describe("claimStatus", () => {
  it("allows a live note on a covered leg under the limit", () => {
    expect(claimStatus(live)).toEqual({ claimable: true });
  });

  it("keeps a deal and a grant live through their expiry second", () => {
    expect(claimStatus({ ...live, nowSeconds: NOW + 86_400 })).toEqual({ claimable: true });
  });

  it.each<[string, Partial<typeof live>, string]>([
    ["another wallet", { wallet: OTHER_WALLET }, "Switch to the wallet this note was sent to."],
    ["a cancelled deal", { deal: { ...live.deal, cancelled: true } }, "This deal was cancelled."],
    ["an expired deal", { nowSeconds: NOW + 86_401 }, "This deal has expired."],
    ["a grant that was never made", { mandate: { ...live.mandate, expiresAt: 0n } }, "The sender has not granted you a right to claim this note."],
    ["a revoked grant", { mandate: { ...live.mandate, revoked: true } }, "The sender revoked your right to claim. Ask them to grant it again."],
    [
      "an expired grant",
      { deal: { expiresAt: NOW + 2 * 86_400, cancelled: false }, nowSeconds: NOW + 86_401 },
      "Your right to claim has expired. Ask the sender to grant it again.",
    ],
    ["a leg the grant does not cover", { mandate: { ...live.mandate, legMask: 2n } }, "Your right to claim does not cover this leg. Ask the sender to grant it again."],
    ["an amount above the limit", { mandate: { ...live.mandate, spentAmount: 1n } }, "This note is above your claim limit. Ask the sender to grant a new limit."],
  ])("refuses a note for %s", (_case, change, reason) => {
    expect(claimStatus({ ...live, ...change })).toEqual({ claimable: false, reason });
  });

  it("gives the first failing reason when several apply", () => {
    expect(claimStatus({ ...live, wallet: OTHER_WALLET, deal: { ...live.deal, cancelled: true } })).toEqual({
      claimable: false,
      reason: "Switch to the wallet this note was sent to.",
    });
  });
});

describe("splitOwnNotes", () => {
  const change: ClaimRow = {
    note: { note: payloadFor({ amountBaseUnits: "5000000", salt: "444" }), commitment: "0xc1", nullifier: "0xn1", blockNumber: 1, txHash: "0xt1" },
    status: { claimable: true },
  };
  const deal = (dealId: string, originator: string) => [{ dealId, originator }];

  it("takes a note addressed to this wallet on a deal it made as its own", () => {
    expect(splitOwnNotes([change], deal(DEAL_ID, WALLET), WALLET)).toEqual({ own: [change.note], forYou: [] });
  });

  it("leaves a note on another wallet's deal among the claims", () => {
    expect(splitOwnNotes([change], deal(DEAL_ID, OTHER_WALLET), WALLET)).toEqual({ own: [], forYou: [change] });
  });

  it("leaves a note among the claims when its deal is not in the scan", () => {
    expect(splitOwnNotes([change], [], WALLET)).toEqual({ own: [], forYou: [change] });
  });

  it("compares deal IDs and addresses without regard to case", () => {
    expect(splitOwnNotes([change], deal(DEAL_ID.toUpperCase(), WALLET.toLowerCase()), WALLET.toLowerCase())).toEqual({ own: [change.note], forYou: [] });
  });
});

describe("refreshClaims", () => {
  const chain = { chainId: 1983, vault: VAULT, deployBlock: 1000 };
  const refresh = (reader: Parameters<typeof refreshClaims>[0]["reader"], scan: ClaimScan | null = null) =>
    refreshClaims({ reader, chain, wallet: WALLET, noteKeyPrivateKey: NOTE_PK, nowSeconds: NOW, scan });

  it("lists a live note sent to this wallet and moves the scan to one block short of the head", async () => {
    const commitment = noteCommitment(note);
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(note, 5000)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false });
    const out = await refresh(fake.reader);
    expect(out.rows.map((row) => row.status)).toEqual([{ claimable: true }]);
    expect(out.scan.scannedTo).toBe(5999);
    expect(out.scan.failedRanges).toEqual([]);
  });

  it("leaves out a note sent to another wallet", async () => {
    const other = payloadFor({ stealthAddress: OTHER_WALLET });
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(other, 5000)], failFrom: new Set(), active: new Set([noteCommitment(other)]), spent: new Set(), revoked: false });
    const out = await refresh(fake.reader);
    expect(out.rows).toEqual([]);
  });

  it("reports an unreadable chunk as a gap, then reads it again and clears the gap", async () => {
    const commitment = noteCommitment(note);
    // Chunks from block 1000 are [1000, 10999], [11000, 20999], and [21000, 25000].
    const fake = fakeClaimReader({ head: 25_000, logs: [await noteLog(note, 15_000)], failFrom: new Set([11_000]), active: new Set([commitment]), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    expect(first.scan.failedRanges).toEqual([{ fromBlock: 11_000, toBlock: 20_999 }]);
    expect(first.rows).toEqual([]);
    expect(fake.getLogs.mock.calls.filter(([f]) => f.fromBlock === 11_000)).toHaveLength(3);

    fake.state.failFrom.clear();
    const second = await refresh(fake.reader, first.scan);
    expect(second.scan.failedRanges).toEqual([]);
    expect(second.rows.map((row) => row.status)).toEqual([{ claimable: true }]);
  });

  it("scans only the blocks after the last scan on a refresh", async () => {
    const fake = fakeClaimReader({ head: 6000, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    fake.getLogs.mockClear();
    fake.state.head = 7000;
    await refresh(fake.reader, first.scan);
    expect(fake.getLogs.mock.calls.map(([f]) => [f.fromBlock, f.toBlock])).toEqual([[6000, 7000]]);
  });

  it("finds a note in the tip block that a lagging endpoint did not return on the first read", async () => {
    // The head answers 6000, but the endpoint that serves the logs is a block behind and has nothing for block 6000 yet.
    const commitment = noteCommitment(note);
    const tipLog = await noteLog(note, 6000);
    const fake = fakeClaimReader({ head: 6000, logs: [], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    expect(first.rows).toEqual([]);

    fake.state.logs = [tipLog];
    const second = await refresh(fake.reader, first.scan);
    expect(second.rows.map((row) => row.note.commitment)).toEqual([commitment]);
  });

  it("keeps one copy of a deal and a grant that the tip overlap reads twice", async () => {
    const fake = fakeClaimReader({
      head: 6000,
      logs: [fundedLog(WALLET, 5999), grantLog(WALLET, 6000)],
      failFrom: new Set(),
      active: new Set(),
      spent: new Set(),
      revoked: false,
    });
    const first = await refresh(fake.reader);
    const second = await refresh(fake.reader, first.scan);
    const third = await refresh(fake.reader, second.scan);
    expect(third.scan.funded).toHaveLength(1);
    expect(third.scan.grants).toHaveLength(1);
  });

  it("does not move the scan back when a lagging endpoint reports a lower head", async () => {
    const fake = fakeClaimReader({ head: 6000, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    fake.state.head = 5999;
    const second = await refresh(fake.reader, first.scan);
    expect(second.scan.scannedTo).toBe(5999);
  });

  it("drops a note once its nullifier is spent", async () => {
    const commitment = noteCommitment(note);
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(note, 5000)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    expect(first.rows).toHaveLength(1);
    fake.state.spent.add(noteNullifier(commitment, note.secret));
    const second = await refresh(fake.reader, first.scan);
    expect(second.rows).toEqual([]);
    expect(second.scan.notes).toEqual([]);
  });

  it("drops the notes of the earlier wallet when the wallet changes", async () => {
    const commitment = noteCommitment(note);
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(note, 5000)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    expect(first.rows).toHaveLength(1);
    const switched = await refreshClaims({ reader: fake.reader, chain, wallet: OTHER_WALLET, noteKeyPrivateKey: NOTE_PK, nowSeconds: NOW, scan: first.scan });
    expect(switched.rows).toEqual([]);
    expect(switched.scan.notes).toEqual([]);
  });

  it("finds the notes again when the wallet switches back", async () => {
    const commitment = noteCommitment(note);
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(note, 5000)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false });
    const first = await refresh(fake.reader);
    const other = await refreshClaims({ reader: fake.reader, chain, wallet: OTHER_WALLET, noteKeyPrivateKey: NOTE_PK, nowSeconds: NOW, scan: first.scan });
    const back = await refresh(fake.reader, other.scan);
    expect(back.rows.map((row) => row.status)).toEqual([{ claimable: true }]);
  });
  it("blocks the claim while the grant is revoked, and allows it once granted again", async () => {
    const commitment = noteCommitment(note);
    const fake = fakeClaimReader({ head: 6000, logs: [await noteLog(note, 5000)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: true });
    const revoked = await refresh(fake.reader);
    expect(revoked.rows.map((row) => row.status)).toEqual([{ claimable: false, reason: "The sender revoked your right to claim. Ask them to grant it again." }]);
    fake.state.revoked = false;
    const granted = await refresh(fake.reader, revoked.scan);
    expect(granted.rows.map((row) => row.status)).toEqual([{ claimable: true }]);
  });
});
