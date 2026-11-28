import { describe, it, expect } from "vitest";
import type { ChartaClient } from "charta-sdk";
import { ChartaMcpServer, CHARTA_MCP_TOOLS } from "../src/server.js";

const SALT = "0x" + "ab".repeat(32);
const DEAL_ID_BYTES32 = "0x" + "cd".repeat(32);

function stubClient() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const client = {
    async createDeal(...args: unknown[]) {
      calls.push({ method: "createDeal", args });
      const input = args[0] as { dealId: string; dealSalt?: string };
      return { dealId: input.dealId, dealIdBytes32: DEAL_ID_BYTES32, dealSalt: input.dealSalt ?? SALT };
    },
    async createDealFromPain001(...args: unknown[]) {
      calls.push({ method: "createDealFromPain001", args });
      return { dealId: "PAIN-1", dealIdBytes32: DEAL_ID_BYTES32, dealSalt: SALT };
    },
  };
  return { calls, server: new ChartaMcpServer(client as unknown as ChartaClient) };
}

function toolSchema(name: string) {
  const tool = CHARTA_MCP_TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

describe("charta MCP dealSalt support", () => {
  it("charta_create_deal forwards dealSalt to the SDK and returns dealIdBytes32 and dealSalt", async () => {
    const { calls, server } = stubClient();
    const res = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "charta_create_deal",
        arguments: { dealId: "MCP-SALT-1", dealSalt: SALT, expiresAt: 1_900_000_000, legs: [] },
      },
    });
    const body = JSON.parse((res?.result as { content: Array<{ text: string }> }).content[0].text);
    expect(calls[0].method).toBe("createDeal");
    expect((calls[0].args[0] as { dealSalt: string }).dealSalt).toBe(SALT);
    expect(body.dealSalt).toBe(SALT);
    expect(body.dealIdBytes32).toBe(DEAL_ID_BYTES32);
  });

  it("charta_ingest_pain001 forwards dealSalt as the sixth SDK argument", async () => {
    const { calls, server } = stubClient();
    await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "charta_ingest_pain001",
        arguments: { xml: "<Document/>", expiresAt: 1_900_000_000, actorMapping: {}, dealSalt: SALT },
      },
    });
    expect(calls[0].method).toBe("createDealFromPain001");
    expect(calls[0].args[5]).toBe(SALT);
  });

  it("advertises dealSalt as an optional 0x + 64 hex string on create and ingest", () => {
    for (const name of ["charta_create_deal", "charta_ingest_pain001"]) {
      const schema = toolSchema(name).inputSchema as {
        required: string[];
        properties: Record<string, { type: string; pattern?: string }>;
      };
      expect(schema.properties.dealSalt.type).toBe("string");
      expect(schema.properties.dealSalt.pattern).toBe("^0x[0-9a-fA-F]{64}$");
      expect(schema.required).not.toContain("dealSalt");
    }
  });

  it("tool descriptions name the createAndFundDeal inputs and carry no Groth16 or setter wording", () => {
    const create = toolSchema("charta_create_deal").description;
    expect(create).toContain("createAndFundDeal(dealIdBytes32, dealSalt");
    for (const tool of CHARTA_MCP_TOOLS) {
      expect(tool.description).not.toMatch(/groth16|setZKVerifier|setJoinSplitVerifier|setter/i);
    }
  });
});
