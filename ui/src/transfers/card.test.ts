import { describe, expect, it } from "vitest";
import { SigningKey, getAddress } from "ethers";
import { CARD_PREFIX, formatCard, parseCard } from "./card";

const WALLET = "0x" + "ab".repeat(20);
const KEY = new SigningKey("0x" + "71".repeat(32)).compressedPublicKey;
const NOT_A_CARD = "Paste the card your recipient copied. It starts with charta-card-v1: and holds their wallet address and note key.";

describe("formatCard and parseCard", () => {
  it("round trips the wallet and the note key", () => {
    expect(parseCard(formatCard(WALLET, KEY))).toEqual({ wallet: getAddress(WALLET), publicKey: KEY });
  });

  it("prints the wallet checksummed and the key in lowercase", () => {
    expect(formatCard(WALLET, "0x03" + "EF".repeat(32))).toBe(`${CARD_PREFIX}:${getAddress(WALLET)}:0x03${"ef".repeat(32)}`);
  });

  it("accepts a card with surrounding whitespace", () => {
    expect(parseCard(`  \n${formatCard(WALLET, KEY)}\n`)).toEqual({ wallet: getAddress(WALLET), publicKey: KEY });
  });

  it.each([
    ["an uncompressed key", `${CARD_PREFIX}:${getAddress(WALLET)}:0x04${"cd".repeat(64)}`],
    ["a short key", `${CARD_PREFIX}:${getAddress(WALLET)}:0x02${"cd".repeat(31)}`],
    ["a key without 0x", `${CARD_PREFIX}:${getAddress(WALLET)}:02${"cd".repeat(32)}`],
    ["a 0x04 prefix on a 33-byte key", `${CARD_PREFIX}:${getAddress(WALLET)}:0x04${"cd".repeat(32)}`],
    ["a 0x00 prefix", `${CARD_PREFIX}:${getAddress(WALLET)}:0x00${"cd".repeat(32)}`],
    ["a bad address", `${CARD_PREFIX}:0x1234:${KEY}`],
    ["text after the key", `${formatCard(WALLET, KEY)} and more`],
    ["an extra part", `${formatCard(WALLET, KEY)}:x`],
    ["another version prefix", `charta-card-v0:${getAddress(WALLET)}:${KEY}`],
    ["a key that is not on the curve", `${CARD_PREFIX}:${getAddress(WALLET)}:0x02${"00".repeat(31)}05`],
    ["an empty string", ""],
  ])("refuses %s", (_name, text) => {
    expect(() => parseCard(text)).toThrow(NOT_A_CARD);
  });
});
