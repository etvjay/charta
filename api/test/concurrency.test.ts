import { describe, it, expect } from "vitest";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { StaticX402Verifier } from "../src/middleware/x402.js";
import { testDbConfig } from "./helpers/db.js";
import { authMessage, serializeBody } from "./helpers/authSigning.js";

async function signAuthHeaders(wallet: Wallet, apiKey: string, method: string, path: string, body?: unknown) {
  const timestamp = Date.now().toString();
  const nonce = hexlify(randomBytes(8));
  const signature = await wallet.signMessage(authMessage(method, path, timestamp, nonce, serializeBody(body)));
  return {
    "x-api-key": apiKey,
    "x-wallet-address": wallet.address,
    "x-wallet-signature": signature,
    "x-auth-timestamp": timestamp,
    "x-auth-nonce": nonce,
  };
}

/**
 * Wraps a client so reads issued outside transactions are slow. This widens the window between
 * a check and the write that follows it, so interleaving requests overlap the way they would
 * under real load. Transactions get the unwrapped client.
 */
function withSlowReads(base: DbClient, ms: number): DbClient {
  return {
    dialect: base.dialect,
    query: base.query.bind(base),
    get: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return base.get<T>(sql, params);
    },
    run: base.run.bind(base),
    transaction: base.transaction.bind(base),
    close: base.close.bind(base),
  };
}

describe("Concurrent requests keep single-writer guarantees", () => {
  const originator = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  const ORIG_KEY = "qie_live_conc_orig_001";

  function dealPayload(dealId: string) {
    return {
      dealId,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      legs: [
        {
          legIndex: 0,
          title: "Supply",
          actorAddress: supplier.address,
          actorSpendingPubKey: supplier.signingKey.compressedPublicKey,
          observerAddresses: [],
          amountBaseUnits: "1000000",
          approvalThreshold: 1,
          approverAddresses: [originator.address],
          terms: { po: "PO-CONC" },
          redactedFieldsForActor: [],
          redactedFieldsForObserver: [],
        },
      ],
    };
  }

  async function slowApp(extra: Record<string, unknown> = {}) {
    const base = await createDbClient(await testDbConfig());
    const app = await buildApp({
      db: withSlowReads(base, 25),
      apiKeys: { [ORIG_KEY]: { actorAddress: originator.address, qieId: "buyer.qie" } },
      ...extra,
    });
    return { app, base };
  }

  it("answers concurrent identical idempotent creates with one 201 and cached 200s, never a 500", async () => {
    const { app, base } = await slowApp();
    try {
      const payload = dealPayload("DEAL-CONC-IDEM");
      const requests = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const h = await signAuthHeaders(originator, ORIG_KEY, "POST", "/api/deals", payload);
          return app.inject({
            method: "POST",
            url: "/api/deals",
            headers: { ...h, "idempotency-key": "conc-idem-1" },
            payload,
          });
        })
      );
      expect(requests.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    } finally {
      await app.close();
      await base.close();
    }
  });

  it("answers concurrent creates of the same dealId with one 201 and 409s, never a 500", async () => {
    const { app, base } = await slowApp();
    try {
      const requests = await Promise.all(
        Array.from({ length: 4 }, async () => {
          const signBody1 = dealPayload("DEAL-CONC-DUP");
          const h = await signAuthHeaders(originator, ORIG_KEY, "POST", "/api/deals", signBody1);
          return app.inject({ method: "POST", url: "/api/deals", headers: h, payload: signBody1});
        })
      );
      expect(requests.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    } finally {
      await app.close();
      await base.close();
    }
  });

  it("redeems an x402 payment exactly once under concurrent replays", async () => {
    const payTo = Wallet.createRandom().address;
    const { app, base } = await slowApp({
      apiKeys: {},
      x402Config: {
        payTo,
        asset: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
        network: "qie-1983",
        priceBaseUnits: "100000",
        verifier: new StaticX402Verifier(),
      },
    });
    try {
      const proof = Buffer.from(
        JSON.stringify({ payer: originator.address, txHash: "0x" + "cd".repeat(32), amountBaseUnits: "100000" }),
        "utf8"
      ).toString("base64");
      const requests = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          app.inject({
            method: "POST",
            url: "/api/x402/deals",
            headers: { "x-payment": proof },
            payload: dealPayload(`DEAL-CONC-X402-${i}`),
          })
        )
      );
      expect(requests.map((r) => r.statusCode).sort()).toEqual([201, 402, 402, 402]);
    } finally {
      await app.close();
      await base.close();
    }
  });
});
