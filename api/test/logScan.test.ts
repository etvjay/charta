import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { Wallet, hexlify } from "ethers";
import { buildApp, buildLoggerOptions } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";
import { webhookTestConfig } from "./helpers/webhookTestConfig.js";
import type { IRelayerAdapter } from "../src/services/chainSyncService.js";

class Capture extends Writable {
  readonly lines: string[] = [];
  _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (err?: Error | null) => void) {
    this.lines.push(chunk.toString());
    cb();
  }
  text(): string {
    return this.lines.join("\n");
  }
}

const rnd = () => hexlify(randomBytes(6)).slice(2).toUpperCase();

describe("log hygiene", () => {
  it("keeps authorization, api key, signature and body secrets out of request logs", async () => {
    const capture = new Capture();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      logger: buildLoggerOptions({ level: "info", stream: capture }),
    });
    app.log.info(
      {
        req: {
          headers: {
            authorization: "Bearer AUTHPROBE" + rnd(),
            "x-api-key": "APIKEYPROBE" + rnd(),
            "x-wallet-signature": "0xSIGPROBE" + rnd(),
          },
          body: { apiKey: "BODYKEYPROBE" + rnd(), secret: "BODYSECPROBE" + rnd() },
        },
      },
      "probe"
    );
    await app.close();
    const out = capture.text();
    expect(out).toContain("probe");
    // Fastify's request serializer drops headers and bodies; the redact list is the second line of defence.
    const redact = buildLoggerOptions({ level: "info" }) as { redact: { paths: string[]; censor: string } };
    for (const path of ["req.headers.authorization", 'req.headers["x-api-key"]', 'req.headers["x-wallet-signature"]', "req.body.apiKey", "req.body.secret"]) {
      expect(redact.redact.paths).toContain(path);
    }
    expect(redact.redact.censor).toBe("[Redacted]");
    for (const probe of ["AUTHPROBE", "APIKEYPROBE", "SIGPROBE", "BODYKEYPROBE", "BODYSECPROBE"]) {
      expect(out).not.toContain(probe);
    }
  });

  it("keeps API keys, signatures, deal terms, webhook secrets and raw bodies out of the logs", async () => {
    const orig = Wallet.createRandom();
    const sup = Wallet.createRandom();
    const ORIG_KEY = "qie_live_logscan_orig_" + rnd();
    const SUP_KEY = "qie_live_logscan_sup_" + rnd();
    const capture = new Capture();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
        [SUP_KEY]: { actorAddress: sup.address, qieId: "supplier.qie" },
      },
      logger: buildLoggerOptions({ level: "info", stream: capture }),
      rateLimitMax: 10_000,
      relayerAdapter: {
        async relayClaimToStealth() {
          return { txHash: "0x" + "aa".repeat(32) };
        },
        async relayJoinSplit() {
          return { txHash: "0x" + "bb".repeat(32) };
        },
      } as IRelayerAdapter,
      ...webhookTestConfig(),
    });

    const sensitive: string[] = [ORIG_KEY, SUP_KEY];
    // Every signed request's wallet signature is secret material for this test.
    const sign = async (...args: Parameters<typeof signAuthHeaders>) => {
      const headers = await signAuthHeaders(...args);
      sensitive.push(headers["x-wallet-signature"]);
      return headers;
    };

    const TERM = "TERM" + rnd();
    const dealId = "DEAL-LOGSCAN-" + rnd();
    const dealBody = {
      dealId,
      expiresAt: Math.floor(Date.now() / 1000) + 86400,
      legs: [
        {
          legIndex: 0,
          title: "Supply " + TERM,
          actorAddress: sup.address,
          actorSpendingPubKey: sup.signingKey.compressedPublicKey,
          observerAddresses: [],
          amountBaseUnits: "5000000",
          approvalThreshold: 1,
          approverAddresses: [orig.address],
          terms: { po: "PO-" + TERM },
          redactedFieldsForActor: [],
          redactedFieldsForObserver: [],
        },
      ],
    };
    sensitive.push(TERM, "PO-" + TERM, "LOGSCAN-" + TERM);

    const created = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: await sign(orig, ORIG_KEY, "POST", "/api/deals", dealBody),
      payload: dealBody,
    });
    expect(created.statusCode).toBe(201);

    const viewPath = `/api/deals/${dealId}/view`;
    const view = await app.inject({ method: "GET", url: viewPath, headers: await sign(sup, SUP_KEY, "GET", viewPath) });
    expect(view.statusCode).toBe(200);

    const hook = { url: "https://erp.example.com/logscan", events: ["deal.funded"] };
    const whRes = await app.inject({
      method: "POST",
      url: "/api/webhooks",
      headers: await sign(orig, ORIG_KEY, "POST", "/api/webhooks", hook),
      payload: hook,
    });
    expect(whRes.statusCode).toBe(201);
    sensitive.push((whRes.json() as { secret: string }).secret);

    const claimPath = `/api/deals/${dealId}/relay-claim`;
    const claimBody = {
      legIndex: 0,
      stealthAddress: "0x" + "22".repeat(20),
      amountBaseUnits: "5000000",
      salt: "0x" + "77".repeat(32),
      signature: "0x" + "00".repeat(65),
      deadline: 9999999999,
    };
    const claim = await app.inject({
      method: "POST",
      url: claimPath,
      headers: await sign(sup, SUP_KEY, "POST", claimPath, claimBody),
      payload: claimBody,
    });
    expect(claim.statusCode).toBeLessThan(500);

    // Malformed JSON carrying a marker: the parser error must not echo the body.
    const badMark = "BADJSON" + rnd();
    const badRaw = `{"legs": "${badMark}"`;
    sensitive.push(badMark);
    const bad = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: { ...(await sign(orig, ORIG_KEY, "POST", "/api/deals", badRaw)), "content-type": "application/json" },
      payload: badRaw,
    });
    expect(bad.statusCode).toBe(400);

    // Signed by the wrong party: rejected, and the signature must not be logged.
    const forgedBody = { ...dealBody, dealId: "DEAL-FORGED-" + rnd() };
    const forged = await app.inject({
      method: "POST",
      url: "/api/deals",
      headers: await sign(sup, SUP_KEY, "POST", "/api/deals", forgedBody),
      payload: { ...forgedBody, legs: [] },
    });
    expect(forged.statusCode).not.toBe(201);

    await app.close();

    const out = capture.text();
    expect(out).toContain("incoming request");
    expect(out).toContain("request completed");
    for (const value of sensitive) {
      expect(out.includes(value), "log leaked a sensitive value").toBe(false);
    }
  });

  it("keeps x-payment and payment-signature header values out of the logs", async () => {
    const capture = new Capture();
    const app = await buildApp({
      ...(await testDbConfig()),
      apiKeys: {},
      logger: buildLoggerOptions({ level: "info", stream: capture }),
    });
    const payProbe = "XPAYPROBE" + rnd();
    const sigProbe = "PAYSIGPROBE" + rnd();
    await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-payment": payProbe, "payment-signature": sigProbe },
    });
    app.log.info({ req: { headers: { "x-payment": payProbe, "payment-signature": sigProbe } } }, "probe");
    await app.close();
    const out = capture.text();
    expect(out).toContain("probe");
    const redact = buildLoggerOptions({ level: "info" }) as { redact: { paths: string[]; censor: string } };
    for (const path of ['req.headers["x-payment"]', 'req.headers["payment-signature"]']) {
      expect(redact.redact.paths).toContain(path);
    }
    expect(out).not.toContain(payProbe);
    expect(out).not.toContain(sigProbe);
  });
});
