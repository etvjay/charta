import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import type { SqliteDb } from "../db/sqlite.js";
import { verifyDualFactorAuth, AuthError } from "../auth/dualFactorAuth.js";
import { ApiKeyService, type OrgRole } from "../auth/apiKeyService.js";
import { RateLimiter } from "../middleware/rateLimiter.js";
import { DealService, HttpError } from "../services/dealService.js";
import { ReceiptService } from "../services/receiptService.js";
import { WebhookService, type WebhookEventType } from "../services/webhookService.js";
import type { IRelayerAdapter } from "../services/chainSyncService.js";
import { QiedexAdapter } from "../adapters/qiedexAdapter.js";
import type { IQiePassAdapter } from "../adapters/qiePassAdapter.js";
import { parsePain001ToDeal, type Pain001ActorMapping } from "../adapters/pain001Parser.js";

const EVM_ADDRESS_SCHEMA = { type: "string", pattern: "^0x[a-fA-F0-9]{40}$" };

const createDealSchema = {
  body: {
    type: "object",
    required: ["dealId", "expiresAt", "legs"],
    properties: {
      dealId: { type: "string", minLength: 3, maxLength: 64 },
      expiresAt: { type: "integer", minimum: 1 },
      requireVerifiedKyc: { type: "boolean" },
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
            encryptedTermsBlob: { type: "string" },
            redactedFieldsForActor: { type: "array", items: { type: "string" } },
            redactedFieldsForObserver: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  },
};

const issueKeySchema = {
  body: {
    type: "object",
    required: ["actorAddress", "qieId", "role"],
    properties: {
      actorAddress: EVM_ADDRESS_SCHEMA,
      qieId: { type: "string", minLength: 1, maxLength: 128 },
      role: { type: "string", enum: ["ORG_ADMIN", "OPERATOR", "AUDITOR", "ERP_SERVICE"] },
    },
  },
};

const pain001Schema = {
  body: {
    type: "object",
    required: ["xml", "actorMapping", "expiresAt"],
    properties: {
      xml: { type: "string", minLength: 10, maxLength: 512_000 },
      expiresAt: { type: "integer", minimum: 1 },
      requireVerifiedKyc: { type: "boolean" },
      actorMapping: { type: "object" },
    },
  },
};

const relayClaimSchema = {
  body: {
    type: "object",
    required: ["legIndex", "stealthAddress", "amountBaseUnits", "salt", "deadline", "signature"],
    properties: {
      legIndex: { type: "integer", minimum: 0, maximum: 254 },
      stealthAddress: EVM_ADDRESS_SCHEMA,
      amountBaseUnits: { type: "string", pattern: "^[0-9]{1,15}$" },
      salt: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
      deadline: { type: "integer", minimum: 1 },
      signature: { type: "string", pattern: "^0x[a-fA-F0-9]{128,140}$" },
    },
  },
};

const relayJoinSplitSchema = {
  body: {
    type: "object",
    required: ["legIndex", "inCommitment", "inNullifier", "outCommitments", "encryptedNotes", "proof"],
    properties: {
      legIndex: { type: "integer", minimum: 0, maximum: 254 },
      inCommitment: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
      inNullifier: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
      outCommitments: {
        type: "array",
        minItems: 2,
        maxItems: 2,
        items: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
      },
      encryptedNotes: {
        type: "array",
        minItems: 2,
        maxItems: 2,
        items: { type: "string", minLength: 2 },
      },
      proof: { type: "string", pattern: "^0x[a-fA-F0-9]+$" },
    },
  },
};

export interface RouteDeps {
  dealService: DealService;
  receiptService: ReceiptService;
  qiedexAdapter: QiedexAdapter;
  apiKeyService: ApiKeyService;
  webhookService: WebhookService;
  rateLimiter: RateLimiter;
  relayerAdapter?: IRelayerAdapter;
  qiePassAdapter?: IQiePassAdapter;
  db: SqliteDb;
}

function authenticateAndRateLimit(
  req: FastifyRequest,
  reply: FastifyReply,
  deps: RouteDeps,
  allowedRoles?: OrgRole[]
): ApiKeyIdentity | null {
  try {
    const ipRl = deps.rateLimiter.consume(`ip:${req.ip}`);
    if (!ipRl.allowed) {
      reply.code(429).header("Retry-After", String(ipRl.retryAfterSec)).send({
        error: "Rate limit exceeded",
      });
      return null;
    }
    const caller = verifyDualFactorAuth(req, deps.apiKeyService, deps.db, allowedRoles);
    const rl = deps.rateLimiter.consume(caller.keyId);
    if (!rl.allowed) {
      reply.code(429).header("Retry-After", String(rl.retryAfterSec)).send({
        error: "Rate limit exceeded",
      });
      return null;
    }
    return caller;
  } catch (err) {
    if (err instanceof AuthError) {
      reply.code(err.statusCode).send({ error: err.message });
      return null;
    }
    throw err;
  }
}

export function registerDealRoutes(app: FastifyInstance, deps: RouteDeps) {
  // Org API Key Management
  app.post<{ Body: { actorAddress: string; qieId: string; role: OrgRole } }>(
    "/api/orgs/keys",
    { schema: issueKeySchema },
    async (req, reply) => {
      const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN"]);
      if (!caller) return;
      const { actorAddress, qieId, role } = req.body;
      if (actorAddress.toLowerCase() !== caller.actorAddress.toLowerCase()) {
        return reply.code(403).send({ error: "ORG_ADMIN may only issue keys for their own organization address" });
      }
      const issued = deps.apiKeyService.issueKey(actorAddress, qieId, role);
      return reply.code(201).send(issued);
    }
  );

  app.get("/api/orgs/keys", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    return reply.code(200).send({ keys: deps.apiKeyService.listKeysForActor(caller.actorAddress) });
  });

  app.delete<{ Params: { keyId: string } }>("/api/orgs/keys/:keyId", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN"]);
    if (!caller) return;
    const ok = deps.apiKeyService.revokeKey(req.params.keyId, caller.actorAddress);
    if (!ok) return reply.code(404).send({ error: "API key not found or not owned by caller" });
    return reply.code(200).send({ revoked: true, keyId: req.params.keyId });
  });

  // Deal Listing & Creation
  app.get<{ Querystring: { status?: string; limit?: string; offset?: string } }>(
    "/api/deals",
    async (req, reply) => {
      const caller = authenticateAndRateLimit(req, reply, deps);
      if (!caller) return;
      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      return reply.code(200).send(deps.dealService.listDealsForActor(caller, req.query.status, limit, offset));
    }
  );

  app.post<{ Body: CreateDealInput }>(
    "/api/deals",
    { schema: createDealSchema },
    async (req, reply) => {
      const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR", "ERP_SERVICE"]);
      if (!caller) return;
      try {
        if (req.body.requireVerifiedKyc) {
          if (!deps.qiePassAdapter) {
            return reply.code(503).send({ error: "QIE Pass KYC adapter not configured" });
          }
          const participants = new Set<string>([caller.actorAddress]);
          for (const leg of req.body.legs) {
            participants.add(leg.actorAddress);
            for (const a of leg.approverAddresses) participants.add(a);
            for (const o of leg.observerAddresses) participants.add(o);
          }
          for (const addr of participants) {
            const ok = await deps.qiePassAdapter.isVerified(addr);
            if (!ok) {
              return reply.code(403).send({
                error: `Participant ${addr} lacks verified QIE Pass KYC attestation`,
              });
            }
          }
        }
        const idemKey =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"]
            : undefined;
        const result = deps.dealService.createDeal(req.body, caller, idemKey, "POST", "/api/deals");
        return reply.code(result.statusCode).send(result.body);
      } catch (err) {
        if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
        throw err;
      }
    }
  );

  // Inbound ISO 20022 pain.001 XML -> Canonical Deal Sheet
  app.post<{
    Body: {
      xml: string;
      actorMapping: Record<string, Pain001ActorMapping>;
      expiresAt: number;
      requireVerifiedKyc?: boolean;
    };
  }>("/api/deals/from-pain001", { schema: pain001Schema }, async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR", "ERP_SERVICE"]);
    if (!caller) return;
    try {
      const parsed = parsePain001ToDeal(req.body.xml, req.body.actorMapping, req.body.expiresAt);
      if (req.body.requireVerifiedKyc) {
        if (!deps.qiePassAdapter) {
          return reply.code(503).send({ error: "QIE Pass KYC adapter not configured" });
        }
        const participants = new Set<string>([caller.actorAddress]);
        for (const leg of parsed.legs) {
          participants.add(leg.actorAddress);
          for (const a of leg.approverAddresses) participants.add(a);
          for (const o of leg.observerAddresses) participants.add(o);
        }
        for (const addr of participants) {
          if (!(await deps.qiePassAdapter.isVerified(addr))) {
            return reply.code(403).send({
              error: `Participant ${addr} lacks verified QIE Pass KYC attestation`,
            });
          }
        }
      }
      const idemKey =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"]
          : undefined;
      const result = deps.dealService.createDeal(parsed, caller, idemKey, "POST", "/api/deals/from-pain001");
      return reply.code(result.statusCode).send(result.body);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // Scoped Views & Receipts
  app.get<{ Params: { id: string } }>("/api/deals/:id/view", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      const view = deps.dealService.getScopedView(req.params.id, caller);
      return reply.code(200).send(view);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{
    Params: { id: string };
    Querystring: { legIndex?: string; format?: string };
  }>("/api/deals/:id/receipt", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      const rawLeg = req.query.legIndex;
      if (typeof rawLeg !== "string" || !/^\d+$/.test(rawLeg)) {
        return reply.code(400).send({ error: "Valid integer legIndex query param required" });
      }
      const legIndex = Number(rawLeg);
      if (legIndex < 0 || legIndex > 254) {
        return reply.code(400).send({ error: "legIndex must be between 0 and 254" });
      }
      const receipt = deps.receiptService.generateScopedReceipt(req.params.id, legIndex, caller);
      if (req.query.format === "xml") {
        return reply.code(200).header("content-type", "application/xml; charset=utf-8").send(receipt.xml);
      }
      return reply.code(200).send(receipt.json);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  // Hosted Relayer Endpoints
  app.post<{
    Params: { id: string };
    Body: {
      legIndex: number;
      stealthAddress: string;
      amountBaseUnits: string;
      salt: string;
      deadline: number;
      signature: string;
    };
  }>("/api/deals/:id/relay-claim", { schema: relayClaimSchema }, async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    if (!deps.relayerAdapter) {
      return reply.code(503).send({ error: "Relayer adapter not configured" });
    }
    try {
      const view = deps.dealService.getScopedView(req.params.id, caller);
      const targetLeg = view.legs.find((l) => l.legIndex === req.body.legIndex);
      if (!targetLeg || (targetLeg.role !== "ACTOR" && targetLeg.role !== "ORIGINATOR")) {
        return reply.code(403).send({ error: "Caller is not authorized to relay claims for this leg" });
      }
      const deal = deps.dealService.getDealRecord(req.params.id);
      const res = await deps.relayerAdapter.relayClaimToStealth({
        dealIdBytes32: deal.dealIdBytes32,
        legIndex: req.body.legIndex,
        stealthAddress: req.body.stealthAddress,
        amountBaseUnits: req.body.amountBaseUnits,
        salt: req.body.salt,
        actorAddress: caller.actorAddress,
        deadline: req.body.deadline,
        signature: req.body.signature,
      });
      return reply.code(200).send(res);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{
    Params: { id: string };
    Body: {
      legIndex: number;
      inCommitment: string;
      inNullifier: string;
      outCommitments: [string, string];
      encryptedNotes: [string, string];
      proof: string;
    };
  }>("/api/deals/:id/joinsplit", { schema: relayJoinSplitSchema }, async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    if (!deps.relayerAdapter) {
      return reply.code(503).send({ error: "Relayer adapter not configured" });
    }
    try {
      const view = deps.dealService.getScopedView(req.params.id, caller);
      const targetLeg = view.legs.find((l) => l.legIndex === req.body.legIndex);
      if (!targetLeg || (targetLeg.role !== "ACTOR" && targetLeg.role !== "ORIGINATOR")) {
        return reply.code(403).send({ error: "Caller is not authorized to relay JoinSplit for this leg" });
      }
      const deal = deps.dealService.getDealRecord(req.params.id);
      const res = await deps.relayerAdapter.relayJoinSplit({
        dealIdBytes32: deal.dealIdBytes32,
        legIndex: req.body.legIndex,
        inCommitment: req.body.inCommitment,
        inNullifier: req.body.inNullifier,
        outCommitments: req.body.outCommitments,
        encryptedNotes: req.body.encryptedNotes,
        proof: req.body.proof,
      });
      return reply.code(200).send(res);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // Webhooks
  app.post<{ Body: { url: string; events: WebhookEventType[] } }>(
    "/api/webhooks",
    async (req, reply) => {
      const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE"]);
      if (!caller) return;
      try {
        const sub = deps.webhookService.registerWebhook(caller.actorAddress, req.body.url, req.body.events);
        return reply.code(201).send(sub);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
  );

  // QIEDEX Swap Quote
  app.get<{
    Querystring: {
      tokenIn?: string;
      tokenOut?: string;
      amountIn?: string;
      slippageBps?: string;
      acceptHighImpact?: string;
    };
  }>("/api/qiedex/quote", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;

    const { tokenIn, tokenOut, amountIn, slippageBps, acceptHighImpact } = req.query;
    if (!tokenIn || !tokenOut || !amountIn || !/^\d+$/.test(amountIn)) {
      return reply.code(400).send({ error: "tokenIn, tokenOut, and positive integer amountIn are required" });
    }
    const parsedSlippage = slippageBps !== undefined ? Number(slippageBps) : undefined;
    try {
      const quote = await deps.qiedexAdapter.getQuote({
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
