import { describe, it, expect } from "vitest";
import { Interface, Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { bodySha256Hex } from "../src/auth/dualFactorAuth.js";
import {
  EvmX402Verifier,
  x402MinConfirmations,
  type X402ChainReader,
  type X402Requirement,
} from "../src/middleware/x402.js";
import { testDbConfig } from "./helpers/db.js";

const PAY_TO = "0x" + "22".repeat(20);
const ASSET = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const X402_PATH = "/api/x402/deals";
const TRANSFER_IFACE = new Interface(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

interface FakeReceipt {
  status: number | null;
  blockNumber: number;
  logs: Array<{ address: string; topics: string[]; data: string }>;
}

function fakeChain(opts: { chainId: number; head: number; receipts: Record<string, FakeReceipt> }): X402ChainReader {
  return {
    async getNetwork() {
      return { chainId: BigInt(opts.chainId) };
    },
    async getBlockNumber() {
      return opts.head;
    },
    async getTransactionReceipt(hash: string) {
      return opts.receipts[hash] ?? null;
    },
  };
}

function paidReceipt(payer: string, blockNumber: number, value = 100000n): FakeReceipt {
  const { topics, data } = TRANSFER_IFACE.encodeEventLog("Transfer", [payer, PAY_TO, value]);
  return { status: 1, blockNumber, logs: [{ address: ASSET, topics: [...topics], data }] };
}

function requirement(resource: string): X402Requirement {
  return {
    scheme: "exact",
    network: "qie-1983",
    maxAmountRequired: "100000",
    asset: ASSET,
    payTo: PAY_TO,
    resource,
    description: "test",
  };
}

async function paymentHeader(payer: Wallet, resource: string, txHash: string): Promise<string> {
  const signature = await payer.signMessage(`CHARTA-X402:${resource}:${txHash}`);
  return Buffer.from(JSON.stringify({ txHash, signature }), "utf8").toString("base64");
}

describe("T-10 EVM x402 verifier checks chain id and confirmations (B-012)", () => {
  const TX = "0x" + "d1".repeat(32);

  it("rejects a payment whose RPC reports a different chain id", async () => {
    const payer = Wallet.createRandom();
    const provider = fakeChain({ chainId: 1984, head: 200, receipts: { [TX]: paidReceipt(payer.address, 150) } });
    const verifier = new EvmX402Verifier("http://unused.invalid", 1983, { provider, minConfirmations: 1 });
    const result = await verifier.verifyPayment(await paymentHeader(payer, X402_PATH, TX), requirement(X402_PATH));
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/chain/i);
  });

  it("rejects a transaction with fewer confirmations than the minimum, and accepts it once enough blocks exist", async () => {
    const payer = Wallet.createRandom();
    const low = fakeChain({ chainId: 1983, head: 105, receipts: { [TX]: paidReceipt(payer.address, 100) } });
    const tooFew = new EvmX402Verifier("http://unused.invalid", 1983, { provider: low, minConfirmations: 12 });
    const rejected = await tooFew.verifyPayment(await paymentHeader(payer, X402_PATH, TX), requirement(X402_PATH));
    expect(rejected.valid).toBe(false);
    expect(rejected.reason).toBe("Transaction not confirmed");

    // head 111 and receipt block 100 give 111 - 100 + 1 = 12 confirmations.
    const enough = fakeChain({ chainId: 1983, head: 111, receipts: { [TX]: paidReceipt(payer.address, 100) } });
    const accepted = new EvmX402Verifier("http://unused.invalid", 1983, { provider: enough, minConfirmations: 12 });
    const ok = await accepted.verifyPayment(await paymentHeader(payer, X402_PATH, TX), requirement(X402_PATH));
    expect(ok.valid).toBe(true);
  });

  it("reads X402_MIN_CONFIRMATIONS, defaulting to 12, and rejects a non-integer", () => {
    const saved = process.env.X402_MIN_CONFIRMATIONS;
    try {
      delete process.env.X402_MIN_CONFIRMATIONS;
      expect(x402MinConfirmations()).toBe(12);
      process.env.X402_MIN_CONFIRMATIONS = "3";
      expect(x402MinConfirmations()).toBe(3);
      process.env.X402_MIN_CONFIRMATIONS = "abc";
      expect(() => x402MinConfirmations()).toThrow(/X402_MIN_CONFIRMATIONS/);
    } finally {
      if (saved === undefined) delete process.env.X402_MIN_CONFIRMATIONS;
      else process.env.X402_MIN_CONFIRMATIONS = saved;
    }
  });
});

describe("T-11 x402 payment is bound to the request body (B-003)", () => {
  function leg(supplier: Wallet) {
    return {
      legIndex: 0,
      title: "Supply",
      actorAddress: supplier.address,
      actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
      observerAddresses: [],
      amountBaseUnits: "1000000",
      approvalThreshold: 1,
      approverAddresses: [supplier.address],
      terms: { po: "PO-BIND" },
      redactedFieldsForActor: [],
      redactedFieldsForObserver: [],
    };
  }
  function bodyText(dealId: string, supplier: Wallet): string {
    return JSON.stringify({ dealId, expiresAt: Math.floor(Date.now() / 1000) + 3600, legs: [leg(supplier)] });
  }

  it("rejects a payment signed for body A when it is replayed with body B at the same URL", async () => {
    const payer = Wallet.createRandom();
    const supplier = Wallet.createRandom();
    const txHash = "0x" + "e1".repeat(32);
    const provider = fakeChain({ chainId: 1983, head: 200, receipts: { [txHash]: paidReceipt(payer.address, 150) } });
    const db: DbClient = await createDbClient(await testDbConfig());
    const app = await buildApp({
      db,
      apiKeys: {},
      x402Config: {
        payTo: PAY_TO,
        asset: ASSET,
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new EvmX402Verifier("http://unused.invalid", 1983, { provider, minConfirmations: 12 }),
      },
    });
    try {
      const bodyA = bodyText("DEAL-BIND-A", supplier);
      const bodyB = bodyText("DEAL-BIND-B", supplier);
      const json = { "content-type": "application/json" };

      const challenge = await app.inject({ method: "POST", url: X402_PATH, headers: json, payload: bodyA });
      expect(challenge.statusCode).toBe(402);
      const resource = challenge.json().accepts[0].resource as string;
      expect(resource).toBe(`${X402_PATH}#body=${bodySha256Hex(Buffer.from(bodyA, "utf8"))}`);

      const header = await paymentHeader(payer, resource, txHash);
      const replayed = await app.inject({
        method: "POST",
        url: X402_PATH,
        headers: { ...json, "x-payment": header },
        payload: bodyB,
      });
      expect(replayed.statusCode).toBe(402);

      const paid = await app.inject({
        method: "POST",
        url: X402_PATH,
        headers: { ...json, "x-payment": header },
        payload: bodyA,
      });
      expect(paid.statusCode).toBe(201);
    } finally {
      await app.close();
      await db.close();
    }
  });
});
