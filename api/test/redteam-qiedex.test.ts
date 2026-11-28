import { describe, it, expect, afterEach, vi } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../src/app.js";
import { QiedexAdapter } from "../src/adapters/qiedexAdapter.js";
import { HttpError } from "../src/services/dealService.js";
import { testDbConfig } from "./helpers/db.js";
import { signAuthHeaders } from "./helpers/authSigning.js";

const ORG = Wallet.createRandom();
const KEY = "qie_live_qiedex_org_01";
const QUOTE_URL = "/api/qiedex/quote?tokenIn=QIE&tokenOut=QUSDC&amountIn=1000";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function quote(url: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  // The app builds its QiedexAdapter with the global fetch, so the stub must be in place before buildApp.
  const app = await buildApp({
    ...(await testDbConfig()),
    apiKeys: { [KEY]: { actorAddress: ORG.address, qieId: "buyer.qie" } },
  });
  try {
    const h = await signAuthHeaders(ORG, KEY, "GET", url);
    return await app.inject({ method: "GET", url, headers: h });
  } finally {
    await app.close();
  }
}

describe("RT-B-001 QIEDEX route errors (D-16 follow-up)", () => {
  it("an upstream 500 becomes 503 with the fixed message", async () => {
    const fetchMock = vi.fn(async () => new Response("upstream detail", { status: 500 }));
    const r = await quote(QUOTE_URL, fetchMock);
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: "QIEDEX quote unavailable" });
    expect(r.body).not.toContain("upstream detail");
  });

  it("a network failure is not echoed: 503 with the fixed message and no host or error text", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.5:443");
    });
    const r = await quote(QUOTE_URL, fetchMock);
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toContain("ECONNREFUSED");
    expect(r.body).not.toContain("10.0.0.5");
    expect(r.json()).toEqual({ error: "QIEDEX quote unavailable" });
  });

  it("slippageBps=0 is a 400 with the slippage message", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const r = await quote(`${QUOTE_URL}&slippageBps=0`, fetchMock);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "Slippage bps must be an integer between 1 and 5000" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a price impact above 10% without acceptHighImpact is a 422 with the impact message", async () => {
    const fetchMock = vi.fn(async () => Response.json({ amountOut: "900", priceImpactPct: 12.5 }));
    const r = await quote(QUOTE_URL, fetchMock);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toEqual({ error: "QIEDEX price impact 12.5% exceeds 10% safety limit" });
  });

  it("a successful upstream quote passes through with 200", async () => {
    const fetchMock = vi.fn(async () => Response.json({ amountOut: "990", priceImpactPct: 0.4 }));
    const r = await quote(QUOTE_URL, fetchMock);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ amountOut: "990", priceImpactPct: 0.4 });
  });
});

describe("RT-B-001 QiedexAdapter error types", () => {
  const base = "https://dex.test";
  const params = { tokenIn: "QIE", tokenOut: "QUSDC", amountIn: "1000" };

  it("an upstream non-OK status throws HttpError 503", async () => {
    const adapter = new QiedexAdapter(base, vi.fn(async () => new Response("", { status: 502 })) as unknown as typeof fetch);
    const err = await adapter.getQuote(params).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 503, message: "QIEDEX quote unavailable" });
  });

  it("slippage out of range throws HttpError 400", async () => {
    const adapter = new QiedexAdapter(base, vi.fn() as unknown as typeof fetch);
    for (const slippageBps of [0, 5001, 1.5]) {
      const err = await adapter.getQuote({ ...params, slippageBps }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpError);
      expect(err).toMatchObject({ statusCode: 400, message: "Slippage bps must be an integer between 1 and 5000" });
    }
  });

  it("a price impact over the limit throws HttpError 422 unless acceptHighImpact is set", async () => {
    const fetchFn = vi.fn(async () => Response.json({ amountOut: "1", priceImpactPct: 11 })) as unknown as typeof fetch;
    const adapter = new QiedexAdapter(base, fetchFn);
    const err = await adapter.getQuote(params).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 422, message: "QIEDEX price impact 11% exceeds 10% safety limit" });
    await expect(adapter.getQuote({ ...params, acceptHighImpact: true })).resolves.toMatchObject({ amountOut: "1" });
  });

  it("a network failure becomes HttpError 503 with the fixed message and no upstream text", async () => {
    const network = new Error("connect ECONNREFUSED 10.0.0.5:443");
    const adapter = new QiedexAdapter(base, vi.fn(async () => { throw network; }) as unknown as typeof fetch);
    const err = await adapter.getQuote(params).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 503, message: "QIEDEX quote unavailable" });
    expect((err as Error).message).not.toContain("ECONNREFUSED");
  });

  it("a fetch that never resolves gives 503 within the configured timeout", async () => {
    const hang = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => undefined));
    const adapter = new QiedexAdapter(base, hang as unknown as typeof fetch, { timeoutMs: 50 });
    const started = Date.now();
    const err = await adapter.getQuote(params).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 503, message: "QIEDEX quote unavailable" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(hang.mock.calls[0][1]).toHaveProperty("signal");
  });

  it("a malformed amountOut gives 503", async () => {
    for (const body of [{ amountOut: 990 }, { amountOut: "" }, { amountOut: "abc" }, { amountOut: "-1" }, {}]) {
      const adapter = new QiedexAdapter(base, vi.fn(async () => Response.json(body)) as unknown as typeof fetch);
      const err = await adapter.getQuote(params).catch((e: unknown) => e);
      expect(err, JSON.stringify(body)).toMatchObject({ statusCode: 503, message: "QIEDEX quote unavailable" });
    }
  });

  it("a non-JSON upstream body gives 503", async () => {
    const adapter = new QiedexAdapter(base, vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch);
    const err = await adapter.getQuote(params).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 503, message: "QIEDEX quote unavailable" });
  });

  it("returns only amountOut, priceImpactPct and router from the upstream body", async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ amountOut: "990", priceImpactPct: 0.4, router: "0xabc", apiKey: "secret", debug: { trace: "x" } })
    ) as unknown as typeof fetch;
    const quote = await new QiedexAdapter(base, fetchFn).getQuote(params);
    expect(Object.keys(quote).sort()).toEqual(["amountOut", "priceImpactPct", "router"]);
    expect(quote).toEqual({ amountOut: "990", priceImpactPct: 0.4, router: "0xabc" });
  });

  it("omits optional fields the upstream does not send", async () => {
    const fetchFn = vi.fn(async () => Response.json({ amountOut: "990", extra: 1 })) as unknown as typeof fetch;
    const quote = await new QiedexAdapter(base, fetchFn).getQuote(params);
    expect(quote).toEqual({ amountOut: "990" });
    expect(Object.keys(quote)).toEqual(["amountOut"]);
  });
});
