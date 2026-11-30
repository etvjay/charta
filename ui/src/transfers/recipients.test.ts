import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Signer } from "ethers";
import type { ClaimMandate } from "./claims";
import {
  MAX_LIVE_RECIPIENTS,
  SEND_REASONS,
  checkSend,
  grantRecipientMandate,
  liveRecipients,
  liveRecipientsWithRevoke,
  recipientMandateCap,
  recordSend,
  resetSendRecords,
  revocable,
  revokeRecipientMandate,
  sendRecords,
  type SendDeal,
} from "./recipients";

const NOW = 1_800_000_000;
const DEAL_ID = `0x${"12".repeat(32)}`;
const OTHER_DEAL_ID = `0x${"34".repeat(32)}`;
const CONFIG = { chainId: 1983, vault: `0x${"ab".repeat(20)}`, token: `0x${"cd".repeat(20)}` };
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const CREATOR = addr(0xc0);
const WALLET = addr(0xa1);
const OTHER_WALLET = addr(0xb2);

const deal = (over: Partial<SendDeal> = {}): SendDeal => ({
  originator: CREATOR,
  expiresAt: NOW + 1000,
  cancelled: false,
  remainingBalance: 500n,
  ...over,
});

const mandate = (over: Partial<ClaimMandate> = {}): ClaimMandate => ({
  legMask: 1n,
  maxAmount: 100n,
  spentAmount: 0n,
  expiresAt: BigInt(NOW + 1000),
  revoked: false,
  ...over,
});

const NO_MANDATE = mandate({ legMask: 0n, maxAmount: 0n, expiresAt: 0n });

/** `count` wallets with a mandate from `make`, and the MandateGranted list a scan would return for them. */
function recipients(count: number, make: (i: number) => ClaimMandate = () => mandate(), base = 0x1000) {
  const actors = Array.from({ length: count }, (_, i) => addr(base + i));
  const table: Record<string, ClaimMandate> = {};
  actors.forEach((actor, i) => (table[actor] = make(i)));
  return { actors, table, grants: actors.map((actor) => ({ actor })) };
}

function check(
  over: {
    creator?: string;
    wallet?: string;
    deal?: SendDeal;
    grants?: { actor: string }[];
    table?: Record<string, ClaimMandate>;
    nowSeconds?: number;
    legIndex?: number;
  } = {}
) {
  const table = over.table ?? {};
  return checkSend({
    creator: over.creator ?? CREATOR,
    dealId: DEAL_ID,
    wallet: over.wallet ?? WALLET,
    deal: over.deal ?? deal(),
    grants: over.grants ?? [],
    mandateOf: async (actor) => table[actor.toLowerCase()] ?? NO_MANDATE,
    nowSeconds: over.nowSeconds ?? NOW,
    legIndex: over.legIndex ?? 0,
  });
}

describe("recipientMandateCap", () => {
  it("adds what the wallet already spent to what is left on the deal", () => {
    expect(recipientMandateCap(0n, 500n)).toBe(500n);
    expect(recipientMandateCap(300n, 200n)).toBe(500n);
  });

  it("is zero when nothing was spent and nothing is left", () => {
    expect(recipientMandateCap(0n, 0n)).toBe(0n);
  });
});

describe("checkSend", () => {
  it("allows the first send to a new wallet", async () => {
    expect(await check()).toEqual({ ok: true, alreadyLive: false });
  });

  it("refuses a connected wallet that is not the creator", async () => {
    expect(await check({ creator: OTHER_WALLET })).toEqual({ ok: false, reason: SEND_REASONS.notCreator });
  });

  it("refuses an expired deal, and still allows a send on the expiry second", async () => {
    expect(await check({ nowSeconds: NOW + 1000 })).toEqual({ ok: true, alreadyLive: false });
    expect(await check({ nowSeconds: NOW + 1001 })).toEqual({ ok: false, reason: SEND_REASONS.expired });
  });

  it("refuses a cancelled deal with its own reason", async () => {
    expect(await check({ deal: deal({ cancelled: true }) })).toEqual({ ok: false, reason: SEND_REASONS.cancelled });
  });

  it("refuses a deal with no balance left", async () => {
    expect(await check({ deal: deal({ remainingBalance: 0n }) })).toEqual({ ok: false, reason: SEND_REASONS.noBalance });
  });

  it("refuses a new wallet once the deal has 15 live recipients", async () => {
    const { grants, table } = recipients(MAX_LIVE_RECIPIENTS);
    expect(await check({ grants, table })).toEqual({ ok: false, reason: SEND_REASONS.limit });
  });

  it("does not count the creator toward the 15", async () => {
    const creatorLive = { [CREATOR]: mandate() };
    const fourteen = recipients(MAX_LIVE_RECIPIENTS - 1);
    expect(
      await check({ grants: [...fourteen.grants, { actor: CREATOR }], table: { ...fourteen.table, ...creatorLive } })
    ).toEqual({ ok: true, alreadyLive: false });

    const fifteen = recipients(MAX_LIVE_RECIPIENTS);
    expect(
      await check({ grants: [...fifteen.grants, { actor: CREATOR }], table: { ...fifteen.table, ...creatorLive } })
    ).toEqual({ ok: false, reason: SEND_REASONS.limit });
  });

  it("lets a repeat send to a live wallet through at the limit", async () => {
    const { actors, grants, table } = recipients(MAX_LIVE_RECIPIENTS);
    expect(await check({ wallet: actors[0], grants, table })).toEqual({ ok: true, alreadyLive: true });
  });

  it("does not count revoked, expired, zero-cap, or other-leg grants", async () => {
    const live = recipients(MAX_LIVE_RECIPIENTS - 1);
    const dead = recipients(
      4,
      (i) => [mandate({ revoked: true }), mandate({ expiresAt: BigInt(NOW - 1) }), mandate({ maxAmount: 0n }), mandate({ legMask: 2n })][i],
      0x2000
    );
    expect(await check({ grants: [...live.grants, ...dead.grants], table: { ...live.table, ...dead.table } })).toEqual({
      ok: true,
      alreadyLive: false,
    });
  });
});

describe("send records", () => {
  beforeEach(() => resetSendRecords());

  it("keeps commitments for each deal and wallet, without repeats", () => {
    recordSend(DEAL_ID, WALLET, "0x01");
    recordSend(DEAL_ID, WALLET, "0x02");
    recordSend(DEAL_ID, WALLET, "0x01");
    expect(sendRecords(DEAL_ID, WALLET)).toEqual(["0x01", "0x02"]);
    expect(sendRecords(DEAL_ID, OTHER_WALLET)).toEqual([]);
    expect(sendRecords(OTHER_DEAL_ID, WALLET)).toEqual([]);
    resetSendRecords();
    expect(sendRecords(DEAL_ID, WALLET)).toEqual([]);
  });
});

describe("revocable", () => {
  beforeEach(() => resetSendRecords());

  it("is false with no send records", async () => {
    expect(await revocable({ dealId: DEAL_ID, wallet: WALLET, isCommitmentActive: async () => false })).toBe(false);
  });

  it("is false while a recorded commitment is still active", async () => {
    recordSend(DEAL_ID, WALLET, "0x01");
    recordSend(DEAL_ID, WALLET, "0x02");
    const active = new Set(["0x02"]);
    expect(
      await revocable({ dealId: DEAL_ID, wallet: WALLET, isCommitmentActive: async (_dealId, c) => active.has(c) })
    ).toBe(false);
  });

  it("is true when every recorded commitment is inactive", async () => {
    recordSend(DEAL_ID, WALLET, "0x01");
    recordSend(DEAL_ID, WALLET, "0x02");
    expect(await revocable({ dealId: DEAL_ID, wallet: WALLET, isCommitmentActive: async () => false })).toBe(true);
  });

  it("looks only at the wallet's own sends", async () => {
    recordSend(DEAL_ID, OTHER_WALLET, "0x01");
    expect(await revocable({ dealId: DEAL_ID, wallet: WALLET, isCommitmentActive: async () => false })).toBe(false);
  });
});

function fakeVault() {
  const vault = {
    grantMandate: vi.fn(async () => ({ hash: "0xgrant", wait: async () => ({}) })),
    revokeMandate: vi.fn(async () => ({ hash: "0xrevoke", wait: async () => ({}) })),
  };
  return { vault, contractFactory: () => vault };
}

const signer = { getAddress: async () => CREATOR } as unknown as Signer;

describe("grantRecipientMandate", () => {
  it("sends one grant whose cap is what was spent plus what is left", async () => {
    const fake = fakeVault();
    const out = await grantRecipientMandate({
      signer,
      config: CONFIG,
      dealId: DEAL_ID,
      legIndex: 0,
      wallet: WALLET,
      deal: deal({ remainingBalance: 200n }),
      mandate: mandate({ spentAmount: 300n }),
      expiresAt: NOW + 1000,
      contractFactory: fake.contractFactory,
    });
    expect(out).toEqual({ txHash: "0xgrant" });
    expect(fake.vault.grantMandate).toHaveBeenCalledTimes(1);
    expect(fake.vault.grantMandate).toHaveBeenCalledWith(DEAL_ID, WALLET, 1n, 500n, NOW + 1000);
  });

  it("refuses a zero cap and sends nothing", async () => {
    const fake = fakeVault();
    await expect(
      grantRecipientMandate({
        signer,
        config: CONFIG,
        dealId: DEAL_ID,
        legIndex: 0,
        wallet: WALLET,
        deal: deal({ remainingBalance: 0n }),
        mandate: mandate({ spentAmount: 0n }),
        expiresAt: NOW + 1000,
        contractFactory: fake.contractFactory,
      })
    ).rejects.toThrow(/Nothing is left/);
    expect(fake.vault.grantMandate).not.toHaveBeenCalled();
  });
});

describe("liveRecipients", () => {
  it("lists the wallets other than the creator whose mandate is live", async () => {
    const live = recipients(2);
    const dead = recipients(1, () => mandate({ revoked: true }), 0x3000);
    const grants = [{ actor: CREATOR }, ...live.grants, ...dead.grants];
    const table = { [CREATOR]: mandate(), ...live.table, ...dead.table };
    const out = await liveRecipients({ creator: CREATOR, grants, mandateOf: async (a) => table[a.toLowerCase()] ?? NO_MANDATE, nowSeconds: NOW, legIndex: 0 });
    expect(out).toEqual(live.actors);
  });
});

describe("liveRecipientsWithRevoke", () => {
  it("offers Revoke only where every note sent to the wallet is claimed", async () => {
    resetSendRecords();
    const { actors, table, grants } = recipients(3);
    const [claimed, open, unsent] = actors;
    recordSend(DEAL_ID, claimed, "0xc1");
    recordSend(DEAL_ID, open, "0xc2");
    const active = new Set(["0xc2"]);
    const out = await liveRecipientsWithRevoke({
      dealId: DEAL_ID,
      creator: CREATOR,
      grants: [{ actor: CREATOR }, ...grants],
      mandateOf: async (a) => table[a.toLowerCase()] ?? NO_MANDATE,
      isCommitmentActive: async (_dealId, commitment) => active.has(commitment),
      nowSeconds: NOW,
      legIndex: 0,
    });
    expect(out).toEqual([
      { wallet: claimed, revocable: true },
      { wallet: open, revocable: false },
      { wallet: unsent, revocable: false },
    ]);
  });
});
describe("revokeRecipientMandate", () => {
  it("sends one revoke for the wallet", async () => {
    const fake = fakeVault();
    const out = await revokeRecipientMandate({
      signer,
      config: CONFIG,
      dealId: DEAL_ID,
      wallet: WALLET,
      contractFactory: fake.contractFactory,
    });
    expect(out).toEqual({ txHash: "0xrevoke" });
    expect(fake.vault.revokeMandate).toHaveBeenCalledTimes(1);
    expect(fake.vault.revokeMandate).toHaveBeenCalledWith(DEAL_ID, WALLET);
  });
});
