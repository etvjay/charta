import { ChartaClient, type CreateDealInput, type DealStatus } from "charta-sdk";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const DEAL_SALT_SCHEMA = {
  type: "string",
  pattern: "^0x[0-9a-fA-F]{64}$",
  description: "Optional 32-byte deal salt (0x + 64 hex). Must match the salt used in createAndFundDeal.",
};

export const CHARTA_MCP_TOOLS = [
  {
    name: "charta_establish_business",
    description: "Register and bind a .qie business identity (legalName, jurisdiction, spendingPubKey) to the caller wallet.",
    inputSchema: {
      type: "object",
      required: ["qieId", "legalName", "jurisdiction", "spendingPubKey"],
      properties: {
        qieId: { type: "string" },
        legalName: { type: "string" },
        jurisdiction: { type: "string" },
        spendingPubKey: { type: "string" },
      },
    },
  },
  {
    name: "charta_resolve_qie_id",
    description: "Resolve an established .qie business profile (actorAddress, spendingPubKey, KYC status).",
    inputSchema: {
      type: "object",
      required: ["qieId"],
      properties: { qieId: { type: "string" } },
    },
  },
  {
    name: "charta_create_deal",
    description:
      "Create a scoped multiparty deal sheet on Charta with optional QIE Pass KYC gating. Returns dealIdBytes32 and dealSalt. The originator wallet then calls createAndFundDeal(dealIdBytes32, dealSalt, dealRoot, totalAmount, expiresAt, commitments, legThresholds) on the vault. Pass dealSalt to fix the salt; otherwise the server generates one.",
    inputSchema: {
      type: "object",
      required: ["dealId", "expiresAt", "legs"],
      properties: {
        dealId: { type: "string" },
        dealSalt: DEAL_SALT_SCHEMA,
        expiresAt: { type: "integer" },
        requireVerifiedKyc: { type: "boolean" },
        legs: { type: "array" },
        idempotencyKey: { type: "string" },
      },
    },
  },
  {
    name: "charta_list_deals",
    description: "List caller-authorized deals with optional status filter and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["DRAFT", "FUNDED", "PARTIALLY_SETTLED", "SETTLED", "CANCELLED"] },
        limit: { type: "integer" },
        offset: { type: "integer" },
      },
    },
  },
  {
    name: "charta_get_deal",
    description: "Get canonical metadata for an authorized deal (total amount redacted for non-originators).",
    inputSchema: {
      type: "object",
      required: ["dealId"],
      properties: { dealId: { type: "string" } },
    },
  },
  {
    name: "charta_get_scoped_view",
    description: "Get role-scoped subtransaction view with field-level redaction and stealth envelope.",
    inputSchema: {
      type: "object",
      required: ["dealId"],
      properties: { dealId: { type: "string" } },
    },
  },
  {
    name: "charta_get_receipt",
    description: "Get verifiable Merkle inclusion receipt (JSON or ISO 20022 camt.054 XML) for a settled leg.",
    inputSchema: {
      type: "object",
      required: ["dealId", "legIndex"],
      properties: {
        dealId: { type: "string" },
        legIndex: { type: "integer" },
        format: { type: "string", enum: ["json", "xml"] },
      },
    },
  },
  {
    name: "charta_ingest_pain001",
    description:
      "Ingest an ISO 20022 pain.001 XML payment initiation file into a canonical Charta deal. Returns dealIdBytes32 and dealSalt, as charta_create_deal does. Optional dealSalt pins the salt.",
    inputSchema: {
      type: "object",
      required: ["xml", "expiresAt", "actorMapping"],
      properties: {
        xml: { type: "string" },
        dealSalt: DEAL_SALT_SCHEMA,
        expiresAt: { type: "integer" },
        actorMapping: { type: "object" },
        requireVerifiedKyc: { type: "boolean" },
      },
    },
  },
  {
    name: "charta_compliance_report",
    description: "Generate a scoped compliance, Travel Rule, and audit-trail dossier for a deal.",
    inputSchema: {
      type: "object",
      required: ["dealId"],
      properties: { dealId: { type: "string" } },
    },
  },
  {
    name: "charta_qiedex_quote",
    description: "Fetch a QIEDEX swap quote for QIE -> QUSDC before deal funding.",
    inputSchema: {
      type: "object",
      required: ["tokenIn", "tokenOut", "amountIn"],
      properties: {
        tokenIn: { type: "string" },
        tokenOut: { type: "string" },
        amountIn: { type: "string" },
        slippageBps: { type: "integer" },
      },
    },
  },
];

export class ChartaMcpServer {
  constructor(private readonly client: ChartaClient) {}

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;

    if (req.method === "notifications/initialized") {
      return null;
    }

    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "charta-mcp-server", version: "0.1.0" },
        },
      };
    }

    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: CHARTA_MCP_TOOLS },
      };
    }

    if (req.method === "tools/call") {
      const name = String(req.params?.name ?? "");
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const data = await this.dispatchTool(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: (err as Error).message }],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  private async dispatchTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "charta_establish_business":
        return this.client.establishBusiness({
          qieId: String(args.qieId),
          legalName: String(args.legalName),
          jurisdiction: String(args.jurisdiction),
          spendingPubKey: String(args.spendingPubKey),
        });
      case "charta_resolve_qie_id":
        return this.client.resolveQieId(String(args.qieId));
      case "charta_create_deal": {
        const { idempotencyKey, ...dealInput } = args;
        return this.client.createDeal(
          dealInput as unknown as CreateDealInput,
          typeof idempotencyKey === "string" ? idempotencyKey : undefined
        );
      }
      case "charta_list_deals":
        return this.client.listDeals({
          status: args.status as DealStatus | undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
          offset: typeof args.offset === "number" ? args.offset : undefined,
        });
      case "charta_get_deal":
        return this.client.getDeal(String(args.dealId));
      case "charta_get_scoped_view":
        return this.client.getScopedView(String(args.dealId));
      case "charta_get_receipt": {
        const dealId = String(args.dealId);
        const legIndex = Number(args.legIndex);
        if (args.format === "xml") {
          return this.client.getReceiptCamt054Xml(dealId, legIndex);
        }
        return this.client.getReceipt(dealId, legIndex);
      }
      case "charta_ingest_pain001":
        return this.client.createDealFromPain001(
          String(args.xml),
          Number(args.expiresAt),
          args.actorMapping as Record<string, never>,
          undefined,
          typeof args.requireVerifiedKyc === "boolean" ? args.requireVerifiedKyc : undefined,
          typeof args.dealSalt === "string" ? args.dealSalt : undefined
        );
      case "charta_compliance_report":
        return this.client.getComplianceReport(String(args.dealId));
      case "charta_qiedex_quote":
        return this.client.getQiedexQuote({
          tokenIn: String(args.tokenIn),
          tokenOut: String(args.tokenOut),
          amountIn: String(args.amountIn),
          slippageBps: typeof args.slippageBps === "number" ? args.slippageBps : undefined,
        });
      default:
        throw new Error(`Unknown Charta MCP tool: ${name}`);
    }
  }
}
