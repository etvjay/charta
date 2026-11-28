import { describe, it, expect } from "vitest";
import { parseVerifierAddresses } from "../src/config/env.js";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

describe("RT-B-001 QIE_VERIFIER_ADDRESSES parsing", () => {
  it("accepts unset and empty values as no verifier", () => {
    expect(parseVerifierAddresses(undefined)).toEqual([]);
    expect(parseVerifierAddresses("")).toEqual([]);
    expect(parseVerifierAddresses("   ")).toEqual([]);
  });

  it("accepts one address and lowercases it", () => {
    expect(parseVerifierAddresses("0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD")).toEqual([
      "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
    ]);
  });

  it("accepts several comma-separated addresses, trims them, lowercases, and deduplicates in order", () => {
    expect(parseVerifierAddresses(` ${A} , ${B.toUpperCase().replace("0X", "0x")},${A.toUpperCase().replace("0X", "0x")} `)).toEqual([A, B]);
  });

  it("rejects a malformed entry and the error names QIE_VERIFIER_ADDRESSES", () => {
    expect(() => parseVerifierAddresses("0x123")).toThrow(/QIE_VERIFIER_ADDRESSES/);
    expect(() => parseVerifierAddresses(`${A},not-an-address`)).toThrow(/QIE_VERIFIER_ADDRESSES/);
    expect(() => parseVerifierAddresses(`0x${"g".repeat(40)}`)).toThrow(/QIE_VERIFIER_ADDRESSES/);
  });
});
