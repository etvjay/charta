import { describe, it, expect } from "vitest";
import { buildApp } from "../src/app.js";
import { testDbConfig } from "./helpers/db.js";

const AUTH_HEADERS = ["x-api-key", "x-wallet-address", "x-wallet-signature", "x-auth-timestamp", "x-auth-nonce"];

async function loadSpec() {
  const app = await buildApp({ ...(await testDbConfig()), apiKeys: {} });
  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    paths: Record<string, Record<string, { parameters?: Array<{ name: string; in: string }>; responses: Record<string, unknown> }>>;
  };
}

describe("D-14: OpenAPI documents the real contract", () => {
  it("documents DELETE /api/orgs/keys/{keyId}", async () => {
    const spec = await loadSpec();
    const op = spec.paths["/api/orgs/keys/{keyId}"]?.delete;
    expect(op).toBeDefined();
    expect(Object.keys(op!.responses)).toEqual(expect.arrayContaining(["200", "401", "403", "404", "429"]));
  });

  it("documents the 401, 403, 409, 422, 429, and 503 responses that POST /api/deals returns", async () => {
    const spec = await loadSpec();
    const codes = Object.keys(spec.paths["/api/deals"].post.responses);
    expect(codes).toEqual(expect.arrayContaining(["201", "400", "401", "403", "409", "422", "429", "503"]));
  });

  it("documents the required auth headers on authenticated operations", async () => {
    const spec = await loadSpec();
    const names = (spec.paths["/api/deals"].post.parameters ?? []).filter((p) => p.in === "header").map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(AUTH_HEADERS));
  });

  it("every authenticated /api operation documents 401 and 429 and the auth headers", async () => {
    const spec = await loadSpec();
    const skipped = new Set(["/api/x402/deals"]);
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (!path.startsWith("/api/") || skipped.has(path)) continue;
      for (const [method, op] of Object.entries(ops)) {
        const codes = Object.keys(op.responses);
        expect(codes, `${method.toUpperCase()} ${path}`).toEqual(expect.arrayContaining(["401", "429"]));
        const names = (op.parameters ?? []).map((p) => p.name);
        expect(names, `${method.toUpperCase()} ${path}`).toEqual(expect.arrayContaining(AUTH_HEADERS));
      }
    }
  });
});
