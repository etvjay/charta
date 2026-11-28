import { describe, it, expect } from "vitest";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { EvmRelayerAdapter, type RelayerChain } from "../src/adapters/evmRelayerAdapter.js";
import { RelayerGuard, relayerGuardConfigFromEnv, utcDay } from "../src/services/relayerGuard.js";
import { HttpError } from "../src/services/dealService.js";
import { testDbConfig } from "./helpers/db.js";

const RELAYER = "0x" + "9a".repeat(20);
const CLAIM = {
  dealIdBytes32: "0x" + "12".repeat(32),
  legIndex: 0,
  stealthAddress: "0x" + "34".repeat(20),
  amountBaseUnits: "1000000",
  salt: "0x" + "56".repeat(32),
  actorAddress: "0x" + "78".repeat(20),
  deadline: 9999999999,
  signature: "0x" + "ab".repeat(65),
};

/** Fake provider + fake vault contract. Records every broadcast. */
class FakeChain implements RelayerChain {
  readonly relayerAddress = RELAYER;
  balance = 10n ** 18n;
  estimate = 200_000n;
  revertReason: string | null = null;
  receiptGas = 150_000n;
  receiptStatus = 1;
  broadcastError: Error | null = null;
  sent: string[] = [];
  estimateCalls = 0;

  async getBalance(): Promise<bigint> {
    return this.balance;
  }

  async estimateGas(method: string): Promise<bigint> {
    this.estimateCalls++;
    if (this.revertReason !== null) {
      throw new Error("execution reverted: " + this.revertReason);
    }
    void method;
    return this.estimate;
  }

  async send(method: string) {
    if (this.broadcastError) throw this.broadcastError;
    this.sent.push(method);
    const hash = "0x" + "ef".repeat(32);
    return {
      hash,
      wait: async () => ({ hash, gasUsed: this.receiptGas, status: this.receiptStatus }),
    };
  }
}

async function openDb(): Promise<DbClient> {
  const db = await createDbClient(await testDbConfig());
  await runMigrations(db);
  return db;
}

async function spentToday(db: DbClient, now: Date): Promise<bigint> {
  const row = await db.get<{ gas_used: number }>("SELECT gas_used FROM relayer_gas_spend WHERE day = ?", [utcDay(now)]);
  return BigInt(row?.gas_used ?? 0);
}

const DEFAULT_CONFIG = {
  maxGasPerTx: 1_500_000n,
  dailyGasBudget: 30_000_000n,
  minBalanceWei: 10n ** 17n,
};

describe("Relayer guard (finding 13)", () => {
  it("returns 422 for a relay that reverts in simulation and sends nothing", async () => {
    const db = await openDb();
    try {
      const chain = new FakeChain();
      chain.revertReason = "InvalidSignature";
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG),
      });
      const err = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).statusCode).toBe(422);
      expect(chain.sent).toEqual([]);
      expect(await spentToday(db, new Date())).toBe(0n);
    } finally {
      await db.close();
    }
  });

  it("returns 422 when the estimate exceeds RELAYER_MAX_GAS_PER_TX and sends nothing", async () => {
    const db = await openDb();
    try {
      const chain = new FakeChain();
      chain.estimate = 2_000_000n;
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG),
      });
      const err = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e);
      expect((err as HttpError).statusCode).toBe(422);
      expect(chain.sent).toEqual([]);
      expect(await spentToday(db, new Date())).toBe(0n);
    } finally {
      await db.close();
    }
  });

  it("returns 429 when the UTC-day gas budget is exhausted, then resets on the next UTC day", async () => {
    const db = await openDb();
    try {
      let now = new Date("2026-03-10T23:00:00Z");
      const chain = new FakeChain();
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, { ...DEFAULT_CONFIG, dailyGasBudget: 400_000n }, () => now),
      });
      await adapter.relayClaimToStealth(CLAIM); // reserves 200k, settles to 150k
      expect(await spentToday(db, now)).toBe(150_000n);

      await adapter.relayClaimToStealth(CLAIM); // 150k + 200k = 350k <= 400k
      chain.receiptGas = 300_000n;
      const err = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e); // 300k + 200k > 400k
      expect((err as HttpError).statusCode).toBe(429);
      expect(chain.sent.length).toBe(2);

      now = new Date("2026-03-11T00:01:00Z");
      chain.receiptGas = 150_000n;
      await adapter.relayClaimToStealth(CLAIM);
      expect(chain.sent.length).toBe(3);
      expect(await spentToday(db, now)).toBe(150_000n);
    } finally {
      await db.close();
    }
  });

  it("returns 503 and sends nothing when the relayer balance is below RELAYER_MIN_BALANCE_WEI", async () => {
    const db = await openDb();
    try {
      const chain = new FakeChain();
      chain.balance = 10n ** 16n;
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG),
      });
      const err = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e);
      expect((err as HttpError).statusCode).toBe(503);
      expect(chain.sent).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("reserves the estimate, sends, and settles the budget to the actual gas used", async () => {
    const db = await openDb();
    try {
      const now = new Date("2026-03-10T12:00:00Z");
      const chain = new FakeChain();
      chain.estimate = 300_000n;
      chain.receiptGas = 120_000n;
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG, () => now),
      });
      const res = await adapter.relayClaimToStealth(CLAIM);
      expect(res.txHash).toBe("0x" + "ef".repeat(32));
      expect(chain.sent).toEqual(["claimToStealthBySig"]);
      expect(await spentToday(db, now)).toBe(120_000n);
    } finally {
      await db.close();
    }
  });

  it("releases the reservation when the broadcast itself fails", async () => {
    const db = await openDb();
    try {
      const now = new Date("2026-03-10T12:00:00Z");
      const chain = new FakeChain();
      chain.broadcastError = new Error("nonce too low");
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG, () => now),
      });
      await expect(adapter.relayClaimToStealth(CLAIM)).rejects.toThrow("nonce too low");
      expect(await spentToday(db, now)).toBe(0n);
    } finally {
      await db.close();
    }
  });

  it("settles to gas used when the mined transaction reverts on-chain", async () => {
    const db = await openDb();
    try {
      const now = new Date("2026-03-10T12:00:00Z");
      const chain = new FakeChain();
      chain.receiptStatus = 0;
      chain.receiptGas = 90_000n;
      const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
        chain,
        guard: new RelayerGuard(db, DEFAULT_CONFIG, () => now),
      });
      const err = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e);
      expect((err as HttpError).statusCode).toBe(502);
      expect(await spentToday(db, now)).toBe(90_000n);
    } finally {
      await db.close();
    }
  });

  it("reads guard limits from the environment with the documented defaults", () => {
    expect(relayerGuardConfigFromEnv({})).toEqual({
      maxGasPerTx: 1_500_000n,
      dailyGasBudget: 30_000_000n,
      minBalanceWei: 100_000_000_000_000_000n,
    });
    expect(
      relayerGuardConfigFromEnv({
        RELAYER_MAX_GAS_PER_TX: "900000",
        RELAYER_DAILY_GAS_BUDGET: "5000000",
        RELAYER_MIN_BALANCE_WEI: "5",
      })
    ).toEqual({ maxGasPerTx: 900_000n, dailyGasBudget: 5_000_000n, minBalanceWei: 5n });
  });
});
