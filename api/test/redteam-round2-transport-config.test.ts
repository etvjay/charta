import { describe, it, expect } from "vitest";
import { parseApiKeysJson, parsePollIntervalMs } from "../src/config/env.js";

const ADDR = "0x" + "ab".repeat(20);
const K = "qie_live_round2_config_001";

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a throw");
}

describe("A5 POLL_INTERVAL_MS", () => {
  it("defaults to 10000 when unset or empty", () => {
    expect(parsePollIntervalMs(undefined)).toBe(10_000);
    expect(parsePollIntervalMs("")).toBe(10_000);
  });

  it.each(["1000", "5000", "2147483647"])("accepts %s", (raw) => {
    expect(parsePollIntervalMs(raw)).toBe(Number(raw));
  });

  it.each(["NaN", "abc", "999", "0", "-1", "1000.5", "1e3", "2147483648", "5000ms"])(
    "rejects %j and names POLL_INTERVAL_MS",
    (raw) => {
      expect(messageOf(() => parsePollIntervalMs(raw))).toMatch(/POLL_INTERVAL_MS/);
    }
  );
});

describe("A5 API_KEYS_JSON shape", () => {
  it("returns no keys when unset or empty", () => {
    expect(parseApiKeysJson(undefined)).toEqual({});
    expect(parseApiKeysJson("")).toEqual({});
  });

  it("accepts a well-formed entry", () => {
    expect(parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR, qieId: "buyer.qie" } }))).toEqual({
      [K]: { actorAddress: ADDR, qieId: "buyer.qie" },
    });
  });

  it("rejects an entry without qieId and names the entry index", () => {
    const msg = messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR } })));
    expect(msg).toMatch(/API_KEYS_JSON/);
    expect(msg).toMatch(/entry 0\b/);
    expect(msg).toMatch(/qieId/);
  });

  it("rejects a blank qieId", () => {
    expect(messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR, qieId: "  " } })))).toMatch(/qieId/);
  });

  it("rejects invalid JSON and names API_KEYS_JSON without echoing the input", () => {
    const msg = messageOf(() => parseApiKeysJson('{"LEAKMARKER": '));
    expect(msg).toMatch(/API_KEYS_JSON/);
    expect(msg).not.toContain("LEAKMARKER");
  });

  it("rejects a top-level array", () => {
    expect(messageOf(() => parseApiKeysJson("[]"))).toMatch(/API_KEYS_JSON/);
  });

  it("rejects an empty key and names the entry index", () => {
    const msg = messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR, qieId: "buyer.qie" }, "  ": { actorAddress: ADDR, qieId: "buyer.qie" } })));
    expect(msg).toMatch(/API_KEYS_JSON/);
    expect(msg).toMatch(/entry 1\b/);
  });

  it("rejects a malformed actorAddress, names the entry index, and does not echo the value", () => {
    const msg = messageOf(() =>
      parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR, qieId: "buyer.qie" }, k2: { actorAddress: "0xLEAKMARKER", qieId: "buyer.qie" } }))
    );
    expect(msg).toMatch(/API_KEYS_JSON/);
    expect(msg).toMatch(/entry 1\b/);
    expect(msg).toMatch(/actorAddress/);
    expect(msg).not.toContain("LEAKMARKER");
  });

  it("rejects an actorAddress that is not 0x plus 40 hex characters", () => {
    expect(messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: "0x" + "ab".repeat(19) } }))))
      .toMatch(/entry 0\b/);
    expect(messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: "ab".repeat(20) } }))))
      .toMatch(/entry 0\b/);
  });

  it("rejects a non-string qieId and does not echo the value", () => {
    const msg = messageOf(() =>
      parseApiKeysJson(JSON.stringify({ [K]: { actorAddress: ADDR, qieId: { x: "QIELEAK" } } }))
    );
    expect(msg).toMatch(/API_KEYS_JSON/);
    expect(msg).toMatch(/entry 0\b/);
    expect(msg).toMatch(/qieId/);
    expect(msg).not.toContain("QIELEAK");
  });

  it("rejects an entry that is not an object", () => {
    expect(messageOf(() => parseApiKeysJson(JSON.stringify({ [K]: "ENTRYLEAK" })))).toMatch(/entry 0\b/);
  });
});
