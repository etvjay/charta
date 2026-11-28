import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { createDbClient, type DbClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { WebhookService, WebhookConfigError, type WebhookTransport, type WebhookTransportRequest } from "../src/services/webhookService.js";
import type { HostResolver } from "../src/net/webhookTarget.js";
import { isPublicIpAddress } from "../src/net/publicIp.js";
import { parseEncryptionKey, isEncryptedSecret, encryptSecret, decryptSecret } from "../src/crypto/secretBox.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

const KEY = Buffer.alloc(32, 0x42);
const OWNER = "0x1111111111111111111111111111111111111111";

const DNS: Record<string, string[]> = {
  "erp.example.com": ["93.184.216.34"],
  localhost: ["127.0.0.1"],
  "mixed.example.com": ["93.184.216.34", "10.0.0.7"],
  "rebind.example.com": ["192.168.0.9"],
};

function fakeResolver(answers: Record<string, string[]>) {
  const state = { answers: { ...answers } };
  const resolver: HostResolver = async (hostname) => {
    const addrs = state.answers[hostname];
    if (!addrs) throw new Error(`ENOTFOUND ${hostname}`);
    return addrs.map((address) => ({ address, family: (address.includes(":") ? 6 : 4) as 4 | 6 }));
  };
  return { resolver, state };
}

function recordingTransport(status = 200, location?: string) {
  const requests: WebhookTransportRequest[] = [];
  const transport: WebhookTransport = async (req) => {
    requests.push(req);
    return { status, location };
  };
  return { transport, requests };
}

async function setup(opts: { key?: Buffer | null; answers?: Record<string, string[]>; transport?: WebhookTransport } = {}) {
  const db: DbClient = await createDbClient(await testDbConfig());
  await runMigrations(db);
  const dns = fakeResolver(opts.answers ?? DNS);
  const rec = recordingTransport();
  const svc = new WebhookService(db, {
    transport: opts.transport ?? rec.transport,
    resolver: dns.resolver,
    encryptionKey: opts.key === undefined ? KEY : opts.key,
  });
  return { db, svc, dns, rec };
}

async function rowCount(db: DbClient): Promise<number> {
  const row = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM webhooks");
  return Number(row?.n ?? 0);
}

describe("isPublicIpAddress", () => {
  const PRIVATE = [
    "0.0.0.0", "10.255.255.255", "100.64.0.1", "100.127.255.254", "127.0.0.1", "127.255.0.9",
    "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.168.0.1", "198.18.0.1",
    "224.0.0.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::127.0.0.1", "64:ff9b::808:808",
    "2002:0a00:0001::1", "2001:db8::1",
  ];
  const PUBLIC = [
    "8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.63.255.255",
    "2606:4700:4700::1111", "2001:4860:4860::8888",
  ];
  it.each(PRIVATE)("treats %s as not public", (ip) => {
    expect(isPublicIpAddress(ip)).toBe(false);
  });
  it.each(PUBLIC)("treats %s as public", (ip) => {
    expect(isPublicIpAddress(ip)).toBe(true);
  });
});

describe("webhook registration: SSRF matrix", () => {
  const REJECTED = [
    "https://localhost/hook",
    "https://sub.localhost/hook",
    "https://127.0.0.1/hook",
    "https://127.255.0.9/hook",
    "https://10.0.0.5/hook",
    "https://172.16.0.1/hook",
    "https://192.168.1.10/hook",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/hook",
    "https://0.0.0.0/hook",
    "https://[::1]/hook",
    "https://[fc00::1]/hook",
    "https://[fe80::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "http://erp.example.com/hook",
    "https://erp.example.com:8443/hook",
    "https://user:pass@erp.example.com/hook",
    "https://user@erp.example.com/hook",
    "https://mixed.example.com/hook",
    "https://rebind.example.com/hook",
    "https://nxdomain.example.invalid/hook",
    "not a url",
  ];

  it.each(REJECTED)("rejects %s and stores nothing", async (url) => {
    const { db, svc } = await setup();
    await expect(svc.registerWebhook(OWNER, url, ["deal.funded"])).rejects.toThrow();
    expect(await rowCount(db)).toBe(0);
  });

  it("accepts a public host and a public literal address", async () => {
    const { svc } = await setup();
    const a = await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    expect(a.webhookId).toMatch(/^wh_/);
    const b = await svc.registerWebhook(OWNER, "https://erp.example.com:443/hook", ["deal.funded"]);
    expect(b.webhookId).toMatch(/^wh_/);
    const c = await svc.registerWebhook(OWNER, "https://[2606:4700:4700::1111]/hook", ["deal.funded"]);
    expect(c.webhookId).toMatch(/^wh_/);
  });

  it("refuses registration with a 503 when no encryption key is configured", async () => {
    const { svc, db } = await setup({ key: null });
    const err = await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]).catch((e) => e);
    expect(err).toBeInstanceOf(WebhookConfigError);
    expect(err.statusCode).toBe(503);
    expect(await rowCount(db)).toBe(0);
  });

  it("returns 400 over HTTP for a private target and 503 when the key is missing", async () => {
    const wallet = Wallet.createRandom();
    const apiKey = "qie_live_webhook_sec_001";
    const base = {
      ...(await testDbConfig()),
      apiKeys: { [apiKey]: { actorAddress: wallet.address, qieId: "buyer.qie" } },
    };
    const withKey = await buildApp({
      ...base,
      webhookEncryptionKey: KEY,
      webhookResolver: fakeResolver(DNS).resolver,
      webhookTransport: recordingTransport().transport,
    });
    const body = { url: "http://169.254.169.254/latest/meta-data/", events: ["deal.funded"] };
    const h = await signAuthHeaders(wallet, apiKey, "POST", "/api/webhooks", body);
    const res = await withKey.inject({ method: "POST", url: "/api/webhooks", headers: h, payload: body });
    expect(res.statusCode).toBe(400);

    const noKey = await buildApp({ ...base, webhookEncryptionKey: undefined });
    const ok = { url: "https://erp.example.com/hook", events: ["deal.funded"] };
    const h2 = await signAuthHeaders(wallet, apiKey, "POST", "/api/webhooks", ok);
    const res2 = await noKey.inject({ method: "POST", url: "/api/webhooks", headers: h2, payload: ok });
    expect(res2.statusCode).toBe(503);
  });
});

describe("webhook delivery: DNS pinning, signing, redirects", () => {
  it("connects to the address validated at delivery time, with the hostname kept for TLS", async () => {
    const { svc, rec } = await setup();
    await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    const result = await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(rec.requests).toHaveLength(1);
    expect(rec.requests[0]).toMatchObject({ hostname: "erp.example.com", address: "93.184.216.34", family: 4, port: 443, path: "/hook" });
  });

  it("refuses delivery when DNS rebinds to a private address after registration", async () => {
    const { svc, rec, dns } = await setup();
    await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    dns.state.answers["erp.example.com"] = ["192.168.1.5"];
    const result = await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(rec.requests).toHaveLength(0);
  });

  it("follows the new validated public address when DNS changes to another public address", async () => {
    const { svc, rec, dns } = await setup();
    await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    dns.state.answers["erp.example.com"] = ["203.0.114.5"];
    await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    expect(rec.requests[0].address).toBe("203.0.114.5");
  });

  it("signs the payload with the decrypted secret and sends only the event headers", async () => {
    const { svc, rec } = await setup();
    const sub = await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    const req = rec.requests[0];
    const ts = req.headers["X-QIE-Timestamp"];
    const expected = "sha256=" + createHmac("sha256", sub.secret).update(`${ts}.${req.body}`).digest("hex");
    expect(req.headers["X-QIE-Signature-256"]).toBe(expected);
    expect(Object.keys(req.headers).sort()).toEqual(
      ["Content-Length", "Content-Type", "X-QIE-Event", "X-QIE-Signature-256", "X-QIE-Timestamp"].sort()
    );
  });

  it("does not follow a redirect to a private address", async () => {
    const rec = recordingTransport(302, "http://10.0.0.1/internal");
    const { svc } = await setup({ transport: rec.transport });
    await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    const result = await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D1" });
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(rec.requests).toHaveLength(1);
  });
});

describe("webhook secrets at rest", () => {
  it("never stores the plaintext secret and binds the ciphertext to its webhook id", async () => {
    const { svc, db } = await setup();
    const a = await svc.registerWebhook(OWNER, "https://erp.example.com/hook", ["deal.funded"]);
    const b = await svc.registerWebhook(OWNER, "https://erp.example.com/other", ["deal.funded"]);
    const rows = await db.query<{ webhook_id: string; secret: string }>("SELECT webhook_id, secret FROM webhooks");
    for (const r of rows) {
      expect(r.secret).not.toContain("whsec_");
      expect(isEncryptedSecret(r.secret)).toBe(true);
    }
    expect(rows.map((r) => r.secret).join("\n")).not.toContain(a.secret);
    expect(rows.map((r) => r.secret).join("\n")).not.toContain(b.secret);

    // Swapping ciphertext between rows must not decrypt (AAD = webhook id).
    const rowA = rows.find((r) => r.webhook_id === a.webhookId)!;
    expect(() => decryptSecret(rowA.secret, KEY, b.webhookId)).toThrow();
    expect(decryptSecret(rowA.secret, KEY, a.webhookId)).toBe(a.secret);
  });

  it("re-encrypts legacy plaintext rows and delivers with the recovered secret", async () => {
    const { svc, db, rec } = await setup();
    await db.run(
      `INSERT INTO webhooks (webhook_id, owner_address, url, secret, events_json, active, created_at)
       VALUES ('wh_legacy01', ?, 'https://erp.example.com/hook', 'whsec_legacyplaintext', '["deal.funded"]', 1, ?)`,
      [OWNER, new Date().toISOString()]
    );
    const report = await svc.reencryptLegacySecrets();
    expect(report).toEqual({ reencrypted: 1, unusable: 0 });
    const row = await db.get<{ secret: string }>("SELECT secret FROM webhooks WHERE webhook_id = 'wh_legacy01'");
    expect(row!.secret).not.toContain("whsec_legacyplaintext");
    expect(isEncryptedSecret(row!.secret)).toBe(true);
    await svc.dispatchEvent(OWNER, "deal.funded", { dealId: "D9" });
    const req = rec.requests[0];
    const expected = "sha256=" + createHmac("sha256", "whsec_legacyplaintext").update(`${req.headers["X-QIE-Timestamp"]}.${req.body}`).digest("hex");
    expect(req.headers["X-QIE-Signature-256"]).toBe(expected);
  });

  it("refuses to use legacy plaintext rows when no key is configured", async () => {
    const { db, rec } = await setup({ key: null });
    await db.run(
      `INSERT INTO webhooks (webhook_id, owner_address, url, secret, events_json, active, created_at)
       VALUES ('wh_legacy02', ?, 'https://erp.example.com/hook', 'whsec_legacyplaintext', '["deal.funded"]', 1, ?)`,
      [OWNER, new Date().toISOString()]
    );
    const svcNoKey = new WebhookService(db, { transport: rec.transport, resolver: fakeResolver(DNS).resolver, encryptionKey: null });
    expect(await svcNoKey.reencryptLegacySecrets()).toEqual({ reencrypted: 0, unusable: 1 });
    const result = await svcNoKey.dispatchEvent(OWNER, "deal.funded", { dealId: "D9" });
    expect(result).toEqual({ sent: 0, failed: 1 });
    expect(rec.requests).toHaveLength(0);
  });

  it("round-trips AES-256-GCM and rejects tampered ciphertext", () => {
    const stored = encryptSecret("whsec_abc", KEY, "wh_x");
    expect(stored.startsWith("enc:v1:")).toBe(true);
    expect(decryptSecret(stored, KEY, "wh_x")).toBe("whsec_abc");
    const tampered = stored.slice(0, -2) + (stored.endsWith("00") ? "11" : "00");
    expect(() => decryptSecret(tampered, KEY, "wh_x")).toThrow();
  });

  it("parses 32-byte keys given as hex or base64 and rejects other lengths", () => {
    const hex = "ab".repeat(32);
    expect(parseEncryptionKey(hex).length).toBe(32);
    expect(parseEncryptionKey(Buffer.alloc(32, 1).toString("base64")).length).toBe(32);
    expect(() => parseEncryptionKey("abcd")).toThrow();
    expect(() => parseEncryptionKey(Buffer.alloc(16, 1).toString("base64"))).toThrow();
  });
});
