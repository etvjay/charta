import { beforeEach, describe, expect, it } from "vitest";
import { getRuntimeConfig, loadRuntimeConfig, resetRuntimeConfig } from "./runtimeConfig";
import { zkFileUrls } from "./transfers/prove";

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe("runtime config", () => {
  beforeEach(() => resetRuntimeConfig());

  it("is empty until loaded and when no URL is set", async () => {
    expect(getRuntimeConfig()).toEqual({});
    await loadRuntimeConfig(undefined, reply({ apiUrl: "https://api.example" }));
    expect(getRuntimeConfig()).toEqual({});
  });

  it("keeps only http(s) URLs and strips a trailing slash", async () => {
    await loadRuntimeConfig("https://cfg.example/config.json", reply({ apiUrl: "https://api.example/", zkBaseUrl: "javascript:alert(1)", extra: "x" }));
    expect(getRuntimeConfig()).toEqual({ apiUrl: "https://api.example" });
  });

  it("reads a separate mainnet API address", async () => {
    await loadRuntimeConfig("https://cfg.example/config.json", reply({ apiUrl: "https://t.example", mainnetApiUrl: "https://m.example/" }));
    expect(getRuntimeConfig()).toEqual({ apiUrl: "https://t.example", mainnetApiUrl: "https://m.example" });
  });

  it("falls back to an empty config when the fetch fails or the body is not JSON", async () => {
    await loadRuntimeConfig("https://cfg.example/config.json", (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    expect(getRuntimeConfig()).toEqual({});
    await loadRuntimeConfig("https://cfg.example/config.json", reply({}, false));
    expect(getRuntimeConfig()).toEqual({});
  });

  it("points the proving files at zkBaseUrl, and at /zk without one", async () => {
    expect(zkFileUrls().joinsplit.zkey).toBe("/zk/joinsplit_plonk.zkey");
    await loadRuntimeConfig("https://cfg.example/config.json", reply({ zkBaseUrl: "https://files.example/zk/" }));
    expect(zkFileUrls().joinsplit).toEqual({ wasm: "https://files.example/zk/joinsplit.wasm", zkey: "https://files.example/zk/joinsplit_plonk.zkey" });
    expect(zkFileUrls().claim.wasm).toBe("https://files.example/zk/deal_claim.wasm");
  });
});
