import { describe, it, expect } from "vitest";
import { parseChainId, parseTrustProxy } from "../src/config/env.js";

describe("parseTrustProxy (A1: IP and CIDR allowlist)", () => {
  it("returns an empty allowlist for an empty value", () => {
    expect(parseTrustProxy("")).toEqual([]);
    expect(parseTrustProxy("   ")).toEqual([]);
  });

  it("treats an unset variable as no trusted proxy", () => {
    expect(parseTrustProxy(undefined)).toEqual([]);
  });

  it("accepts IPv4, IPv6, and CIDR entries in order, trimmed", () => {
    expect(parseTrustProxy("127.0.0.1, 10.0.0.0/8 ,2001:db8::/32, ::1")).toEqual([
      "127.0.0.1",
      "10.0.0.0/8",
      "2001:db8::/32",
      "::1",
    ]);
  });

  it.each(["1", "0", "2", "false", "true", "-1", "1.5", "abc", "yes", "10.0.0.0/33", "2001:db8::/129", "1.2.3.4/x", "127.0.0.1,"])(
    "rejects %j, names TRUST_PROXY, and does not echo the value",
    (raw) => {
      let message = "";
      try {
        parseTrustProxy(raw);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/TRUST_PROXY/);
      expect(message).not.toContain(raw);
    }
  );
});

describe("parseChainId (C-012)", () => {
  it.each(["1983", "1990"])("accepts %s", (raw) => {
    expect(parseChainId(raw)).toBe(Number(raw));
  });

  it.each(["", "1", "abc", "1984", "1983.0"])("rejects %j and names QIE_CHAIN_ID", (raw) => {
    expect(() => parseChainId(raw)).toThrow(/QIE_CHAIN_ID/);
  });

  it("rejects the number 1 passed in place of a string", () => {
    expect(() => parseChainId(1 as unknown as string)).toThrow(/QIE_CHAIN_ID/);
  });
});
