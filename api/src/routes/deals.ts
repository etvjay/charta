import type { FastifyInstance } from "fastify";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import type { SqliteDb } from "../db/sqlite.js";
import { verifyDualFactorAuth, AuthError } from "../auth/dualFactorAuth.js";
import { DealService, HttpError } from "../services/dealService.js";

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
}
