import { describe, it, expect } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

const verifier = Wallet.createRandom();

async function appWith() {
  return buildApp({
    ...(await testDbConfig()),
    apiKeys: {},
    rateLimitMax: 10_000,
    walletOnlyAuth: true,
    verifierAddresses: [verifier.address],
  });
}

async function walletHeaders(wallet: Wallet, method: string, url: string, body?: unknown) {
  const { "x-api-key": _omit, ...rest } = await signAuthHeaders(wallet, "unused", method, url, body);
  return rest;
}

type App = Awaited<ReturnType<typeof appWith>>;

async function call(app: App, wallet: Wallet, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
  return app.inject({ method, url, headers: await walletHeaders(wallet, method, url, body), ...(body === undefined ? {} : { payload: body as object }) });
}

function profileFor(wallet: Wallet, qieId = "acme.qie", legalName = "Acme Ltd") {
  return { qieId, legalName, jurisdiction: "SG", spendingPubKey: wallet.signingKey.publicKey };
}

describe("self-serve business onboarding", () => {
  it("lets a wallet-only caller establish its own QIE ID, unverified", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    const res = await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    expect(res.statusCode).toBe(201);
    expect(res.json().operatorVerifiedAt).toBeNull();
    expect(res.json().actorAddress).toBe(biz.address);
  });

  it("refuses a key until a verifier has verified the QIE ID", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    const body = { actorAddress: biz.address, qieId: "acme.qie", role: "ORG_ADMIN" };
    const res = await call(app, biz, "POST", "/api/orgs/keys", body);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/verified/i);
  });

  it("lets only a listed verifier verify, and never its own ID", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    expect((await call(app, biz, "POST", "/api/qie-id/acme.qie/verify")).statusCode).toBe(403);
    await call(app, verifier, "POST", "/api/orgs/establish", profileFor(verifier, "verifier.qie", "Verifier"));
    expect((await call(app, verifier, "POST", "/api/qie-id/verifier.qie/verify")).statusCode).toBe(403);
    const ok = await call(app, verifier, "POST", "/api/qie-id/acme.qie/verify");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().operatorVerifiedAt).toEqual(expect.any(String));
  });

  it("issues a working key after verification, and the key is not enough to mint more keys at OPERATOR level", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    await call(app, verifier, "POST", "/api/qie-id/acme.qie/verify");

    const issued = await call(app, biz, "POST", "/api/orgs/keys", { actorAddress: biz.address, qieId: "acme.qie", role: "ORG_ADMIN" });
    expect(issued.statusCode).toBe(201);
    const { rawApiKey, keyId } = issued.json();
    expect(typeof rawApiKey).toBe("string");

    const withKey = await app.inject({ method: "GET", url: "/api/orgs/keys", headers: await signAuthHeaders(biz, rawApiKey, "GET", "/api/orgs/keys") });
    expect(withKey.statusCode).toBe(200);
    expect(withKey.json().keys.map((k: { keyId: string }) => k.keyId)).toContain(keyId);

    const opKey = await call(app, biz, "POST", "/api/orgs/keys", { actorAddress: biz.address, qieId: "acme.qie", role: "OPERATOR" });
    expect(opKey.statusCode).toBe(201);
    const escalate = await app.inject({
      method: "POST",
      url: "/api/orgs/keys",
      headers: await signAuthHeaders(biz, opKey.json().rawApiKey, "POST", "/api/orgs/keys", { actorAddress: biz.address, qieId: "acme.qie", role: "ORG_ADMIN" }),
      payload: { actorAddress: biz.address, qieId: "acme.qie", role: "ORG_ADMIN" },
    });
    expect(escalate.statusCode).toBe(403);
  });

  it("blocks new keys again when the business details change after verification", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    await call(app, verifier, "POST", "/api/qie-id/acme.qie/verify");
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz, "acme.qie", "Acme Renamed Ltd"));
    const res = await call(app, biz, "POST", "/api/orgs/keys", { actorAddress: biz.address, qieId: "acme.qie", role: "ORG_ADMIN" });
    expect(res.statusCode).toBe(403);
  });

  it("does not let another wallet take over an established name", async () => {
    const app = await appWith();
    const biz = Wallet.createRandom();
    const other = Wallet.createRandom();
    await call(app, biz, "POST", "/api/orgs/establish", profileFor(biz));
    const res = await call(app, other, "POST", "/api/orgs/establish", profileFor(other));
    expect(res.statusCode).toBe(409);
  });
});
