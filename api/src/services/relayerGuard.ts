import type { DbClient } from "../db/client.js";
import { HttpError } from "./dealService.js";

export interface RelayerGuardConfig {
  /** Largest gas estimate accepted for a single relay (RELAYER_MAX_GAS_PER_TX). */
  maxGasPerTx: bigint;
  /** Total estimated gas per UTC day (RELAYER_DAILY_GAS_BUDGET). */
  dailyGasBudget: bigint;
  /** Native balance below which the relayer refuses to send (RELAYER_MIN_BALANCE_WEI). */
  minBalanceWei: bigint;
}

export interface GasReservation {
  day: string;
  gas: bigint;
}

function readBigInt(raw: string | undefined, fallback: bigint, name: string): bigint {
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(name + " must be a non-negative integer");
  return BigInt(trimmed);
}

/** Reads the relayer guard limits from the environment, using the documented defaults. */
export function relayerGuardConfigFromEnv(env: Record<string, string | undefined> = process.env): RelayerGuardConfig {
  return {
    maxGasPerTx: readBigInt(env.RELAYER_MAX_GAS_PER_TX, 1_500_000n, "RELAYER_MAX_GAS_PER_TX"),
    dailyGasBudget: readBigInt(env.RELAYER_DAILY_GAS_BUDGET, 30_000_000n, "RELAYER_DAILY_GAS_BUDGET"),
    minBalanceWei: readBigInt(env.RELAYER_MIN_BALANCE_WEI, 100_000_000_000_000_000n, "RELAYER_MIN_BALANCE_WEI"),
  };
}

/** UTC calendar day key, YYYY-MM-DD. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Per-transaction cap, low-balance stop, and UTC-day gas budget for the hosted relayer.
 * The budget is reserved (estimate) before broadcast and settled to the actual gas used.
 * Without a DB (scripts and local tools) the budget is kept in process memory.
 */
export class RelayerGuard {
  private readonly memory = new Map<string, bigint>();

  constructor(
    private readonly db: DbClient | undefined,
    readonly config: RelayerGuardConfig,
    private readonly now: () => Date = () => new Date()
  ) {}

  checkBalance(balance: bigint): void {
    if (balance < this.config.minBalanceWei) {
      throw new HttpError(503, "Relayer balance is below the minimum; relay refused");
    }
  }

  checkGasCap(estimate: bigint): void {
    if (estimate > this.config.maxGasPerTx) {
      throw new HttpError(422, "Relay gas estimate " + estimate + " exceeds the per-transaction cap " + this.config.maxGasPerTx);
    }
  }

  /** Reserves the estimate against today's budget. Throws 429 when the budget would be exceeded. */
  async reserve(estimate: bigint): Promise<GasReservation> {
    const day = utcDay(this.now());
    if (!this.db) {
      const used = this.memory.get(day) ?? 0n;
      if (used + estimate > this.config.dailyGasBudget) {
        throw new HttpError(429, "Relayer daily gas budget exhausted");
      }
      this.memory.set(day, used + estimate);
      return { day, gas: estimate };
    }
    const stamp = new Date().toISOString();
    await this.db.run(
      "INSERT INTO relayer_gas_spend (day, gas_used, updated_at) VALUES (?, 0, ?) ON CONFLICT (day) DO NOTHING",
      [day, stamp]
    );
    const res = await this.db.run(
      "UPDATE relayer_gas_spend SET gas_used = gas_used + ?, updated_at = ? WHERE day = ? AND gas_used + ? <= ?",
      [Number(estimate), stamp, day, Number(estimate), Number(this.config.dailyGasBudget)]
    );
    if (res.changes === 0) {
      throw new HttpError(429, "Relayer daily gas budget exhausted");
    }
    return { day, gas: estimate };
  }

  /** Replaces the reserved estimate with the actual gas used (0 releases the reservation). */
  async settle(reservation: GasReservation, actualGas: bigint): Promise<void> {
    const delta = actualGas - reservation.gas;
    if (!this.db) {
      this.memory.set(reservation.day, (this.memory.get(reservation.day) ?? 0n) + delta);
      return;
    }
    await this.db.run("UPDATE relayer_gas_spend SET gas_used = gas_used + ?, updated_at = ? WHERE day = ?", [
      Number(delta),
      new Date().toISOString(),
      reservation.day,
    ]);
  }
}
