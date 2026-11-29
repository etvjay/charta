import { describe, it, expect } from "vitest";
import { Wallet, randomBytes, hexlify } from "ethers";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders, serializeBody } from "./helpers/authSigning.js";

const ORIG_KEY = "qie_live_sign_test_orig_001";
const ISSUE_PATH = "/api/orgs/keys";

/** POST /api/orgs/keys requires the qieId to be established and bound to the caller (D-5). */
async function establishBuyer(app: Awaited<ReturnType<typeof appFor>>, wallet: Wallet) {
  const body = {
    qieId: "buyer.qie",
    legalName: "Buyer Ltd",
    jurisdiction: "US",
    spendingPubKey: wallet.signingKey.compressedPublicKey,
  };
  const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", "/api/orgs/establish", body);
  const res = await app.inject({ method: "POST", url: "/api/orgs/establish", headers, payload: body });
  expect(res.statusCode).toBe(201);
}

async function appFor(wallet: Wallet, rateLimitMax = 10_000) {
  return buildApp({
    ...(await testDbConfig()),
    apiKeys: { [ORIG_KEY]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    rateLimitMax,
  });
}

function issueBody(wallet: Wallet, qieId = "buyer.qie") {
  return { actorAddress: wallet.address, qieId, role: "OPERATOR" };
}

describe("SPEC B: body-bound request signatures", () => {
  it("accepts a signature over the exact body bytes", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    await establishBuyer(app, wallet);
    const body = issueBody(wallet);
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", ISSUE_PATH, body);
    const res = await app.inject({ method: "POST", url: ISSUE_PATH, headers, payload: body });
    expect(res.statusCode).toBe(201);
  });

  it("accepts the readable message format too", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    await establishBuyer(app, wallet);
    const body = issueBody(wallet);
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", ISSUE_PATH, body, { readable: true });
    const res = await app.inject({ method: "POST", url: ISSUE_PATH, headers, payload: body });
    expect(res.statusCode).toBe(201);
  });

  it("rejects a readable signature made over a different body", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", ISSUE_PATH, issueBody(wallet, "buyer.qie"), { readable: true });
    const res = await app.inject({ method: "POST", url: ISSUE_PATH, headers, payload: issueBody(wallet, "attacker.qie") });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a signature made over a different body", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    const signedBody = issueBody(wallet, "buyer.qie");
    const sentBody = issueBody(wallet, "attacker.qie");
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", ISSUE_PATH, signedBody);
    const res = await app.inject({ method: "POST", url: ISSUE_PATH, headers, payload: sentBody });
    expect(res.statusCode).toBe(401);
  });

  it("hashes the raw bytes received, not a re-serialized JSON body", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    await establishBuyer(app, wallet);
    // Whitespace-heavy JSON: JSON.stringify(JSON.parse(raw)) would differ from raw.
    const raw = `{ "actorAddress" : "${wallet.address}",\n  "qieId": "buyer.qie", "role": "OPERATOR" }`;
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "POST", ISSUE_PATH, raw);
    const res = await app.inject({
      method: "POST",
      url: ISSUE_PATH,
      headers: { ...headers, "content-type": "application/json" },
      payload: raw,
    });
    expect(res.statusCode).toBe(201);
  });

  it("rejects a tampered query string", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    const signedUrl = "/api/orgs/keys?page=1";
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "GET", signedUrl);
    const tampered = await app.inject({ method: "GET", url: "/api/orgs/keys?page=2", headers });
    expect(tampered.statusCode).toBe(401);
    const exact = await app.inject({ method: "GET", url: signedUrl, headers: await signAuthHeaders(wallet, ORIG_KEY, "GET", signedUrl) });
    expect(exact.statusCode).toBe(200);
  });

  it("accepts a GET with an empty body signed over the empty-string hash", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    const headers = await signAuthHeaders(wallet, ORIG_KEY, "GET", ISSUE_PATH);
    const res = await app.inject({ method: "GET", url: ISSUE_PATH, headers });
    expect(res.statusCode).toBe(200);
    expect(serializeBody(undefined)).toBe("");
  });

  it("rejects a signature made without the body hash (legacy message format)", async () => {
    const wallet = Wallet.createRandom();
    const app = await appFor(wallet);
    const body = issueBody(wallet);
    const timestamp = Date.now().toString();
    const nonce = hexlify(randomBytes(8));
    const legacy = `QIE-DEAL-API:POST:${ISSUE_PATH}:${timestamp}:${nonce}`;
    const signature = await wallet.signMessage(legacy);
    const res = await app.inject({
      method: "POST",
      url: ISSUE_PATH,
      headers: {
        "x-api-key": ORIG_KEY,
        "x-wallet-address": wallet.address,
        "x-wallet-signature": signature,
        "x-auth-timestamp": timestamp,
        "x-auth-nonce": nonce,
      },
      payload: body,
    });
    expect(res.statusCode).toBe(401);
  });
});
