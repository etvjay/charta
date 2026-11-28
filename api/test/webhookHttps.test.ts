import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { httpsPost } from "../src/net/httpsPost.js";

// Real TLS round trips against a local server. The cert covers "localhost" and a name that does
// not resolve, so a passing test proves the connection used the supplied address, not DNS.
const UNRESOLVABLE = "does-not-resolve.invalid";

let dir: string;
let ca: Buffer;
let server: https.Server;
let port: number;
const hits: Array<{ path: string; body: string; host?: string }> = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "webhook-https-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
      "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=localhost",
      "-addext", `subjectAltName=DNS:localhost,DNS:${UNRESOLVABLE}`,
      "-addext", "basicConstraints=critical,CA:TRUE",
    ],
    { stdio: "ignore" }
  );
  const key = readFileSync(keyPath);
  ca = readFileSync(certPath);
  server = https.createServer({ key, cert: ca }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      hits.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString("utf8"), host: req.headers.host });
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/slow") {
        return; // never respond
      }
      if (req.url === "/big") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(Buffer.alloc(2 * 1024 * 1024, 0x61));
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server?.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

function base(path: string, extra: Partial<Parameters<typeof httpsPost>[0]> = {}) {
  return {
    hostname: UNRESOLVABLE,
    address: "127.0.0.1",
    family: 4 as const,
    port,
    path,
    headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength('{"a":1}')) },
    body: '{"a":1}',
    timeoutMs: 3000,
    maxResponseBytes: 64 * 1024,
    ca,
    ...extra,
  };
}

describe("httpsPost (real transport)", () => {
  it("connects to the supplied address and verifies TLS against the hostname", async () => {
    const before = hits.length;
    const res = await httpsPost(base("/ok"));
    expect(res).toMatchObject({ status: 200, truncated: false });
    const hit = hits[hits.length - 1];
    expect(hits.length).toBe(before + 1);
    expect(hit.path).toBe("/ok");
    expect(hit.body).toBe('{"a":1}');
  });

  it("does not follow redirects", async () => {
    const before = hits.filter((h) => h.path === "/redirect").length;
    const res = await httpsPost(base("/redirect"));
    expect(res.status).toBe(302);
    expect(res.location).toBe("http://169.254.169.254/latest/meta-data/");
    expect(hits.filter((h) => h.path === "/redirect").length).toBe(before + 1);
  });

  it("enforces a timeout", async () => {
    const started = Date.now();
    await expect(httpsPost(base("/slow", { timeoutMs: 300 }))).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("caps the response size and reports truncation", async () => {
    const res = await httpsPost(base("/big", { maxResponseBytes: 4096 }));
    expect(res.status).toBe(200);
    expect(res.truncated).toBe(true);
  });
});
