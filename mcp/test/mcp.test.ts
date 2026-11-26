import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Wallet } from "ethers";
import { buildApp } from "../../api/src/app.js";
import { ChartaClient } from "charta-sdk";
import { ChartaMcpServer } from "../src/server.js";

describe("@charta/mcp-server", () => {
  const orig = Wallet.createRandom();
  const sup = Wallet.createRandom();
  const ORIG_KEY = "qie_live_mcp_orig_001";

  let app: Awaited<ReturnType<typeof buildApp>>;
  let server: ChartaMcpServer;

  beforeAll(async () => {
    app = await buildApp({
      dbPath: ":memory:",
      apiKeys: {
        [ORIG_KEY]: { actorAddress: orig.address, qieId: "buyer.qie" },
      },
    });
    const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const client = new ChartaClient({ baseUrl, apiKey: ORIG_KEY, signer: orig });
    server = new ChartaMcpServer(client);
  });

  afterAll(async () => {
    await app.close();
  });

  it("handles MCP initialize, tools/list, and tools/call end-to-end", async () => {
    const init = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe("charta-mcp-server");

    const list = await server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.length).toBe(10);

    const estRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: {
        name: "charta_establish_business",
        arguments: {
          qieId: "buyer.qie",
          legalName: "Buyer Holdings Ltd",
          jurisdiction: "SG",
          spendingPubKey: orig.signingKey.publicKey,
        },
      },
    });
    const estText = (estRes?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(estText).qieId).toBe("buyer.qie");

    const createRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "charta_create_deal",
        arguments: {
          dealId: "MCP-DEAL-001",
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          legs: [
            {
              legIndex: 0,
              title: "Supply",
              actorAddress: sup.address,
              actorSpendingPubKey: sup.signingKey.publicKey,
              observerAddresses: [],
              amountBaseUnits: "1500000",
              approvalThreshold: 1,
              approverAddresses: [orig.address],
              terms: { po: "PO-MCP" },
              redactedFieldsForActor: [],
              redactedFieldsForObserver: [],
            },
          ],
        },
      },
    });
    const createdText = (createRes?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(createdText).dealId).toBe("MCP-DEAL-001");

    const reportRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "charta_compliance_report",
        arguments: { dealId: "MCP-DEAL-001" },
      },
    });
    const reportText = (reportRes?.result as { content: Array<{ text: string }> }).content[0].text;
    const report = JSON.parse(reportText) as { reportVersion: string; auditTrail: unknown[] };
    expect(report.reportVersion).toBe("charta-compliance-v1");
    expect(report.auditTrail.length).toBeGreaterThanOrEqual(2);
  });
});
