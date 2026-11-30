import { describe, expect, it } from "vitest";
import { NETWORKS } from "./networks";

describe("NETWORKS", () => {
  // Mainnet uses the note key registry only once this line is set. Without it, mainnet stays in card mode.
  it("names the mainnet note key registry deployed on 2026-11-30", () => {
    expect(NETWORKS.mainnet.noteKeyRegistry).toBe("0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00");
  });
});
