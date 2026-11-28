import { describe, it, expect } from "vitest";
import { Wallet, sha256, toUtf8Bytes, verifyMessage } from "ethers";
import { createDealWithX402, type X402Requirement } from "../src/index.js";

type Deal = Parameters<typeof createDealWithX402>[0]["deal"];
const DEAL = { dealId: "X402-SDK-BIND", expiresAt: 1900000000, legs: [] } as unknown as Deal;
const ASSET = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const PAY_TO = "0x" + "22".repeat(20);
const TX_HASH = "0x" + "aa".repeat(32);
const PAYER = Wallet.createRandom();

function challenge(resource: string) {
  return {
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "qie-1983",
        maxAmountRequired: "100000",
        asset: ASSET,
        payTo: PAY_TO,
        resource,
        description: "test",
      },
    ],
  };
}

function stubFetch(responses: Response[]) {
  const calls: Array<{ url: string; init: { body?: string; headers?: Record<string, string> } }> = [];
  const queue = [...responses];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: (init ?? {}) as { body?: string; headers?: Record<string, string> } });
    return queue.shift() as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe("x402 client binds the payment to the exact request body (B-003)", () => {
  it("accepts a challenge whose resource is the path plus the SHA-256 of the sent body bytes", async () => {
    const body = JSON.stringify(DEAL);
    const resource = "/api/x402/deals#body=" + sha256(toUtf8Bytes(body)).slice(2);
    let seen: X402Requirement | undefined;
    const { calls, fetchFn } = stubFetch([
      new Response(JSON.stringify(challenge(resource)), { status: 402 }),
      new Response(JSON.stringify({ dealId: "X402-SDK-BIND" }), { status: 201 }),
    ]);
    const out = await createDealWithX402({
      baseUrl: "http://api.test",
      deal: DEAL,
      fetchFn,
      onPaymentRequired: async (req) => {
        seen = req;
        // The payer signs the resource and the transaction hash, the message the EVM verifier checks.
        const signature = await PAYER.signMessage(`CHARTA-X402:${req.resource}:${TX_HASH}`);
        return { payer: PAYER.address, txHash: TX_HASH, amountBaseUnits: "100000", signature };
      },
    });
    expect(out).toEqual({ dealId: "X402-SDK-BIND" });
    expect(seen?.resource).toBe(resource);
    expect(calls[0].init.body).toBe(body);
    expect(calls[1].init.body).toBe(body);
    const receipt = JSON.parse(
      Buffer.from(calls[1].init.headers?.["x-payment"] ?? "", "base64").toString("utf8")
    ) as { signature?: string };
    expect(receipt.signature).toBeTruthy();
    expect(verifyMessage(`CHARTA-X402:${resource}:${TX_HASH}`, receipt.signature ?? "")).toBe(PAYER.address);
  });

  it("refuses to pay when the challenge resource is not bound to the body", async () => {
    let paid = false;
    const { calls, fetchFn } = stubFetch([
      new Response(JSON.stringify(challenge("/api/x402/deals")), { status: 402 }),
    ]);
    await expect(
      createDealWithX402({
        baseUrl: "http://api.test",
        deal: DEAL,
        fetchFn,
        onPaymentRequired: async () => {
          paid = true;
          return { payer: PAYER.address, txHash: TX_HASH, amountBaseUnits: "100000", signature: "0x" };
        },
      })
    ).rejects.toThrow(/resource/);
    expect(paid).toBe(false);
    expect(calls).toHaveLength(1);
  });
});
