import { describe, it, expect } from "vitest";
import { EvmRelayerAdapter, type RelayerChain } from "../src/adapters/evmRelayerAdapter.js";
import { RelayerGuard } from "../src/services/relayerGuard.js";
import { HttpError } from "../src/services/dealService.js";

const CONFIG = { maxGasPerTx: 1_500_000n, dailyGasBudget: 30_000_000n, minBalanceWei: 1n };
const CLAIM = {
  dealIdBytes32: "0x" + "12".repeat(32),
  legIndex: 0,
  stealthAddress: "0x" + "33".repeat(20),
  amountBaseUnits: "1000",
  salt: "0x" + "44".repeat(32),
  actorAddress: "0x" + "55".repeat(20),
  deadline: 9999999999,
  signature: "0x" + "66".repeat(65),
};

/** Chain whose estimateGas always fails with the given error. Any broadcast is counted and must not happen. */
function chainFailingEstimate(err: unknown, sent: { count: number }): RelayerChain {
  return {
    relayerAddress: "0x" + "9a".repeat(20),
    getBalance: async () => 10n ** 18n,
    estimateGas: async () => {
      throw err;
    },
    send: async () => {
      sent.count++;
      throw new Error("must not broadcast");
    },
  };
}

async function relayFailure(err: unknown): Promise<unknown> {
  const sent = { count: 0 };
  const adapter = new EvmRelayerAdapter("unused", "0x" + "ee".repeat(20), "0x" + "01".repeat(32), {
    chain: chainFailingEstimate(err, sent),
    guard: new RelayerGuard(undefined, CONFIG),
  });
  const failure = await adapter.relayClaimToStealth(CLAIM).catch((e: unknown) => e);
  expect(sent.count).toBe(0);
  return failure;
}

describe("Round 2: relayer estimateGas failures (C4)", () => {
  it("a network error during estimateGas is 503 with the fixed text and no RPC detail", async () => {
    const failure = await relayFailure(
      Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:8545"), { code: "NETWORK_ERROR" })
    );
    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ statusCode: 503, message: "Relayer unavailable" });
    expect((failure as Error).message).not.toContain("ECONNREFUSED");
    expect((failure as Error).message).not.toContain("10.0.0.5");
  });

  it("an RPC timeout during estimateGas is 503 with the fixed text", async () => {
    const failure = await relayFailure(Object.assign(new Error("request timeout"), { code: "TIMEOUT" }));
    expect(failure).toMatchObject({ statusCode: 503, message: "Relayer unavailable" });
  });

  it("a CALL_EXCEPTION revert is 422 with the fixed text and no revert detail", async () => {
    const failure = await relayFailure(
      Object.assign(new Error("missing revert data"), {
        code: "CALL_EXCEPTION",
        shortMessage: "missing revert data (action=estimateGas)",
      })
    );
    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ statusCode: 422, message: "Transaction would revert" });
  });

  it("an error whose message contains execution reverted is 422 with the fixed text", async () => {
    const failure = await relayFailure(new Error("execution reverted: InvalidSignature"));
    expect(failure).toMatchObject({ statusCode: 422, message: "Transaction would revert" });
    expect((failure as Error).message).not.toContain("InvalidSignature");
  });
});
