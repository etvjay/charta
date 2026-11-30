import { describe, expect, it } from "vitest";
import type { JsonRpcProvider } from "ethers";
import { READ_RPC_URLS, readRequest, withReadRace, withReadRetry } from "./readRpc";

// Fake providers only carry the URL they were built for. These tests make no network calls.
const fakeProvider = (url: string) => ({ url }) as unknown as JsonRpcProvider;
const urlOf = (provider: JsonRpcProvider) => (provider as unknown as { url: string }).url;

const testnetUrls = [1, 2, 3, 4, 5].map((n) => `https://rpc${n}testnet.qie.digital`);
const mainnetUrls = [1, 2, 3, 4, 5].map((n) => `https://rpc${n}mainnet.qie.digital`);

describe("READ_RPC_URLS", () => {
  it("lists rpc1 to rpc5 on each network and leaves out testnet rpc6", () => {
    expect(READ_RPC_URLS.testnet).toEqual(testnetUrls);
    expect(READ_RPC_URLS.mainnet).toEqual(mainnetUrls);
    expect(READ_RPC_URLS.testnet).not.toContain("https://rpc6testnet.qie.digital");
  });
});

describe("readRequest", () => {
  it("gives each read a short timeout, so a silent endpoint counts as an error", () => {
    const timeout = readRequest(testnetUrls[0]).timeout;
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(15_000);
  });
});

describe("withReadRetry", () => {
  it("tries the first endpoint first and stops at its answer", async () => {
    const seen: string[] = [];
    const result = await withReadRetry(
      "testnet",
      async (p) => {
        seen.push(urlOf(p));
        return "ok";
      },
      { makeProvider: fakeProvider, baseDelayMs: 0 },
    );
    expect(result).toBe("ok");
    expect(seen).toEqual(testnetUrls.slice(0, 1));
  });

  it("moves on to the next endpoint after an error", async () => {
    const seen: string[] = [];
    const result = await withReadRetry(
      "mainnet",
      async (p) => {
        const url = urlOf(p);
        seen.push(url);
        if (url === mainnetUrls[0]) throw new Error("timeout");
        return url;
      },
      { makeProvider: fakeProvider, baseDelayMs: 0 },
    );
    expect(result).toBe(mainnetUrls[1]);
    expect(seen).toEqual(mainnetUrls.slice(0, 2));
  });

  it("waits and tries the whole list again after a full round fails", async () => {
    let calls = 0;
    const started = Date.now();
    const result = await withReadRetry(
      "testnet",
      async (p) => {
        calls++;
        if (calls <= testnetUrls.length) throw new Error("down");
        return urlOf(p);
      },
      { makeProvider: fakeProvider, baseDelayMs: 50 },
    );
    expect(result).toBe(testnetUrls[0]);
    expect(calls).toBe(testnetUrls.length + 1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  });

  it("throws the last error after every round fails", async () => {
    const calls: string[] = [];
    const attempt = withReadRetry(
      "testnet",
      async (p) => {
        const url = urlOf(p);
        calls.push(url);
        throw new Error(`down ${url}`);
      },
      { makeProvider: fakeProvider, baseDelayMs: 0 },
    );
    await expect(attempt).rejects.toThrow(`down ${testnetUrls[4]}`);
    expect(calls).toHaveLength(testnetUrls.length * 3);
  });

  it("stops after the number of rounds it was given", async () => {
    let calls = 0;
    const attempt = withReadRetry(
      "mainnet",
      async () => {
        calls++;
        throw new Error("down");
      },
      { makeProvider: fakeProvider, baseDelayMs: 0, rounds: 1 },
    );
    await expect(attempt).rejects.toThrow("down");
    expect(calls).toBe(mainnetUrls.length);
  });
});

describe("withReadRace", () => {
  it("keeps the first answer, not the first endpoint", async () => {
    const result = await withReadRace(
      "mainnet",
      async (p) => {
        const url = urlOf(p);
        if (url === mainnetUrls[0]) await new Promise((r) => setTimeout(r, 50));
        return url;
      },
      { makeProvider: fakeProvider },
    );
    expect(result).toBe(mainnetUrls[1]);
  });

  it("does not wait for a slow endpoint once another one answered", async () => {
    const started = Date.now();
    const result = await withReadRace(
      "mainnet",
      async (p) => {
        const url = urlOf(p);
        if (url === mainnetUrls[0]) await new Promise((r) => setTimeout(r, 5000));
        return url;
      },
      { makeProvider: fakeProvider },
    );
    expect(result).toBe(mainnetUrls[1]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("asks every endpoint at once, so a fast one is not stuck behind a slow one", async () => {
    const seen: string[] = [];
    await withReadRace(
      "testnet",
      async (p) => {
        seen.push(urlOf(p));
        return "ok";
      },
      { makeProvider: fakeProvider },
    );
    expect(seen.sort()).toEqual([...testnetUrls].sort());
  });

  it("throws the last error when every endpoint fails", async () => {
    const attempt = withReadRace(
      "testnet",
      async (p) => {
        throw new Error(`down ${urlOf(p)}`);
      },
      { makeProvider: fakeProvider, baseDelayMs: 0, rounds: 1 },
    );
    await expect(attempt).rejects.toThrow(`down ${testnetUrls[4]}`);
  });

  it("tries the whole list again after a round fails", async () => {
    let calls = 0;
    const result = await withReadRace(
      "testnet",
      async (p) => {
        calls++;
        if (calls <= testnetUrls.length) throw new Error("down");
        return urlOf(p);
      },
      { makeProvider: fakeProvider, baseDelayMs: 0 },
    );
    expect(result).toBe(testnetUrls[0]);
    // Every round asks every endpoint, so a second round is one full list again.
    expect(calls).toBe(testnetUrls.length * 2);
  });
});
