import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Railpack builds the API and starts it with `npm start`. Without this script the deploy fails with "No start command detected".
describe("api package scripts", () => {
  it("starts the built server through the published entry point", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.scripts.start).toBe("node bin/charta-api.js");
  });
});
