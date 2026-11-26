import type { FastifyInstance } from "fastify";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import type { SqliteDb } from "../db/sqlite.js";
import { verifyDualFactorAuth, AuthError } from "../auth/dualFactorAuth.js";
import { DealService, HttpError } from "../services/dealService.js";
import { ReceiptService } from "../services/receiptService.js";
import { QiedexAdapter } from "../adapters/qiedexAdapter.js";

const EVM_ADDRESS_SCHEMA = { type: "string", pattern: "^0x[a-fA-F0-9]{40}$" };

const createDealSchema = {
  body: {
    type: "object",
    required: ["dealId", "expiresAt", "legs"],
    properties: {
      dealId: { type: "string", minLength: 3, maxLength: 64 },
      expiresAt: { type: "integer", minimum: 1 },
      legs: {
        type: "array",
        minItems: 1,
        maxItems: 255,
        items: {
          type: "object",
          required: [
            "legIndex",
            "title",
            "actorAddress",
            "actorSpendingPubKey",
            "observerAddresses",
            "amountBaseUnits",
            "approvalThreshold",
            "approverAddresses",
            "terms",
            "redactedFieldsForActor",
            "redactedFieldsForObserver",
          ],
          properties: {
            legIndex: { type: "integer", minimum: 0, maximum: 254 },
            title: { type: "string", minLength: 1 },
            actorAddress: EVM_ADDRESS_SCHEMA,
            actorQieId: { type: "string" },
            actorSpendingPubKey: { type: "string", pattern: "^0x[a-fA-F0-9]{66,130}$" },
            observerAddresses: { type: "array", items: EVM_ADDRESS_SCHEMA },
            amountBaseUnits: { type: "string", pattern: "^[0-9]{1,15}$" },
            approvalThreshold: { type: "integer", minimum: 1, maximum: 255 },
            approverAddresses: { type: "array", items: EVM_ADDRESS_SCHEMA },
            terms: { type: "object", additionalProperties: { type: "string" } },
            redactedFieldsForActor: { type: "array", items: { type: "string" } },
            redactedFieldsForObserver: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  },
};

export function registerDealRoutes(
  app: FastifyInstance,
  dealService: DealService,
  receiptService: ReceiptService,
  qiedexAdapter: QiedexAdapter,
  apiKeys: Record<string, ApiKeyIdentity>,
  db?: SqliteDb
) {
  app.post<{ Body: CreateDealInput }>(
    "/api/deals",
    { schema: createDealSchema },
    async (req, reply) => {
      try {
        const caller = verifyDualFactorAuth(req, apiKeys, db);
        const idemKey =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"]
            : undefined;
        const result = dealService.createDeal(req.body, caller, idemKey, "POST", "/api/deals");
        return reply.code(result.statusCode).send(result.body);
      } catch (err) {
        if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
        if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
        throw err;
      }
    }
  );

  app.get<{ Params: { id: string } }>("/api/deals/:id/view", async (req, reply) => {
    try {
      const caller = verifyDualFactorAuth(req, apiKeys, db);
      const view = dealService.getScopedView(req.params.id, caller);
      return reply.code(200).send(view);
    } catch (err) {
      if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{
    Params: { id: string };
    Querystring: { legIndex?: string; format?: string };
  }>("/api/deals/:id/receipt", async (req, reply) => {
    try {
      const caller = verifyDualFactorAuth(req, apiKeys, db);
      const rawLeg = req.query.legIndex;
      if (typeof rawLeg !== "string" || !/^\d+$/.test(rawLeg)) {
        return reply.code(400).send({ error: "Valid integer legIndex query param required" });
      }
      const legIndex = Number(rawLeg);
      if (legIndex < 0 || legIndex > 254) {
        return reply.code(400).send({ error: "legIndex must be between 0 and 254" });
      }
      const receipt = receiptService.generateScopedReceipt(req.params.id, legIndex, caller);
      if (req.query.format === "xml") {
        return reply.code(200).header("content-type", "application/xml; charset=utf-8").send(receipt.xml);
      }
      return reply.code(200).send(receipt.json);
    } catch (err) {
      if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{
    Querystring: {
      tokenIn?: string;
      tokenOut?: string;
      amountIn?: string;
      slippageBps?: string;
      acceptHighImpact?: string;
    };
  }>("/api/qiedex/quote", async (req, reply) => {
    try {
      verifyDualFactorAuth(req, apiKeys, db);
    } catch (err) {
      if (err instanceof AuthError) return reply.code(401).send({ error: err.message });
      throw err;
    }

    const { tokenIn, tokenOut, amountIn, slippageBps, acceptHighImpact } = req.query;
    if (!tokenIn || !tokenOut || !amountIn || !/^\d+$/.test(amountIn)) {
      return reply.code(400).send({ error: "tokenIn, tokenOut, and positive integer amountIn are required" });
    }
    const parsedSlippage = slippageBps !== undefined ? Number(slippageBps) : undefined;
    try {
      const quote = await qiedexAdapter.getQuote({
        tokenIn,
        tokenOut,
        amountIn,
        slippageBps: parsedSlippage,
        acceptHighImpact: acceptHighImpact === "true",
      });
      return reply.code(200).send(quote);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
}
