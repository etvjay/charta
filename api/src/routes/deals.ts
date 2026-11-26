import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import type { SqliteDb } from "../db/sqlite.js";
import { verifyDualFactorAuth, AuthError } from "../auth/dualFactorAuth.js";
import { ApiKeyService, type OrgRole } from "../auth/apiKeyService.js";
import { RateLimiter } from "../middleware/rateLimiter.js";
import { DealService, HttpError } from "../services/dealService.js";
import { ReceiptService } from "../services/receiptService.js";
import { WebhookService, type WebhookEventType } from "../services/webhookService.js";
import { ComplianceService } from "../services/complianceService.js";
import { QieIdService } from "../services/qieIdService.js";
import { requireX402Payment, type X402Config } from "../middleware/x402.js";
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

const establishBusinessSchema = {
  body: {
    type: "object",
    required: ["qieId", "legalName", "jurisdiction", "spendingPubKey"],
    properties: {
      qieId: { type: "string", minLength: 5, maxLength: 40 },
      legalName: { type: "string", minLength: 2, maxLength: 160 },
      jurisdiction: { type: "string", minLength: 2, maxLength: 10 },
      spendingPubKey: { type: "string", pattern: "^0x[a-fA-F0-9]{66,130}$" },
    },
  },
};

export interface RouteDeps {
  dealService: DealService;
  receiptService: ReceiptService;
  qiedexAdapter: QiedexAdapter;
  apiKeyService: ApiKeyService;
  webhookService: WebhookService;
  complianceService: ComplianceService;
  qieIdService: QieIdService;
  rateLimiter: RateLimiter;
  relayerAdapter?: IRelayerAdapter;
  qiePassAdapter?: IQiePassAdapter;
  x402Config?: X402Config;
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
        const resolvedDeal = deps.qieIdService.resolveDealLegs(req.body);
        const verdict = await deps.complianceService.evaluateDealCompliance(
          resolvedDeal,
          caller.actorAddress,
          deps.qiePassAdapter
        );
        if (!verdict.passed) {
          return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
        }
        const idemKey =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"]
            : undefined;
        const result = deps.dealService.createDeal(resolvedDeal, caller, idemKey, "POST", "/api/deals");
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
      if (req.body.requireVerifiedKyc !== undefined) {
        parsed.requireVerifiedKyc = req.body.requireVerifiedKyc;
      }
      const verdict = await deps.complianceService.evaluateDealCompliance(
        parsed,
        caller.actorAddress,
        deps.qiePassAdapter
      );
      if (!verdict.passed) {
        return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
      }
      const idemKey =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"]
          : undefined;
      const result = deps.dealService.createDeal(parsed, caller, idemKey, "POST", "/api/deals/from-pain001");
      if (result.statusCode === 201) {
        deps.complianceService.recordAuditEvent(parsed.dealId, caller.actorAddress, "DEAL_CREATED_PAIN001", {
          travelRuleTriggered: verdict.travelRuleTriggered,
        });
      }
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

  // QIE ID Business Establishment & Lookup
  app.post<{
    Body: { qieId: string; legalName: string; jurisdiction: string; spendingPubKey: string };
  }>("/api/orgs/establish", { schema: establishBusinessSchema }, async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN"]);
    if (!caller) return;
    try {
      const kycVerified = deps.qiePassAdapter
        ? await deps.qiePassAdapter.isVerified(caller.actorAddress)
        : false;
      const profile = deps.qieIdService.establishBusiness({
        qieId: req.body.qieId,
        actorAddress: caller.actorAddress,
        legalName: req.body.legalName,
        jurisdiction: req.body.jurisdiction,
        spendingPubKey: req.body.spendingPubKey,
        kycVerified,
      });
      deps.complianceService.recordAuditEvent(`org:${profile.qieId}`, caller.actorAddress, "BUSINESS_ESTABLISHED", {
        legalName: profile.legalName,
        jurisdiction: profile.jurisdiction,
      });
      return reply.code(201).send(profile);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{ Params: { qieId: string } }>("/api/qie-id/:qieId", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    const profile = deps.qieIdService.resolveQieId(req.params.qieId);
    if (!profile) return reply.code(404).send({ error: "QIE ID not established" });
    return reply.code(200).send(profile);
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

  app.get("/api/webhooks", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE", "AUDITOR"]);
    if (!caller) return;
    return reply.code(200).send({ webhooks: deps.webhookService.listWebhooks(caller.actorAddress) });
  });

  app.delete<{ Params: { webhookId: string } }>("/api/webhooks/:webhookId", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE"]);
    if (!caller) return;
    const ok = deps.webhookService.revokeWebhook(req.params.webhookId, caller.actorAddress);
    if (!ok) return reply.code(404).send({ error: "Webhook not found or not owned by caller" });
    return reply.code(200).send({ revoked: true, webhookId: req.params.webhookId });
  });

  // RESTful Deal Resource & Lifecycle
  app.get<{ Params: { id: string } }>("/api/deals/:id", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      // Enforce scoped access before returning deal metadata
      deps.dealService.getScopedView(req.params.id, caller);
      const deal = deps.dealService.getDealRecord(req.params.id);
      const isOrig = deal.originatorAddress.toLowerCase() === caller.actorAddress.toLowerCase();
      return reply.code(200).send({
        ...deal,
        totalAmountBaseUnits: isOrig ? deal.totalAmountBaseUnits : "REDACTED",
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.post<{ Params: { id: string } }>("/api/deals/:id/cancel", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    try {
      const deal = deps.dealService.getDealRecord(req.params.id);
      if (deal.originatorAddress.toLowerCase() !== caller.actorAddress.toLowerCase()) {
        return reply.code(403).send({ error: "Only deal originator may cancel a DRAFT deal" });
      }
      if (deal.status !== "DRAFT") {
        return reply.code(409).send({ error: `Cannot cancel deal in status ${deal.status}` });
      }
      deps.db.prepare("UPDATE deals SET status = 'CANCELLED' WHERE deal_id = ?").run(deal.dealId);
      deps.complianceService.recordAuditEvent(deal.dealId, caller.actorAddress, "DEAL_CANCELLED", {});
      return reply.code(200).send({ dealId: deal.dealId, status: "CANCELLED" });
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  // Compliance Audit Trail & Dossier
  app.get<{ Params: { id: string } }>("/api/compliance/deals/:id/audit-trail", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      deps.dealService.getScopedView(req.params.id, caller);
      const deal = deps.dealService.getDealRecord(req.params.id);
      const isOrig = deal.originatorAddress.toLowerCase() === caller.actorAddress.toLowerCase();
      return reply.code(200).send({
        dealId: req.params.id,
        events: deps.complianceService.getAuditTrail(req.params.id, isOrig),
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/compliance/deals/:id/report", async (req, reply) => {
    const caller = authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      const report = deps.complianceService.generateComplianceReport(
        req.params.id,
        caller,
        deps.dealService
      );
      return reply.code(200).send(report);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  // x402 Agent Pay-Per-Deal Endpoint (HTTP 402 Payment Required)
  app.post<{ Body: CreateDealInput }>(
    "/api/x402/deals",
    { schema: createDealSchema },
    async (req, reply) => {
      if (!deps.x402Config) {
        return reply.code(503).send({ error: "x402 payment gateway not configured" });
      }
      const ipRl = deps.rateLimiter.consume(`ip:${req.ip}`);
      if (!ipRl.allowed) {
        return reply.code(429).header("Retry-After", String(ipRl.retryAfterSec)).send({
          error: "Rate limit exceeded",
        });
      }
      let resolvedDeal: CreateDealInput;
      try {
        resolvedDeal = deps.qieIdService.resolveDealLegs(req.body);
      } catch (err) {
        if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
        throw err;
      }
      const payment = await requireX402Payment(
        req,
        reply,
        deps.db,
        deps.x402Config,
        "Create a Charta multiparty confidential deal sheet"
      );
      if (!payment) return;

      const agentIdentity: ApiKeyIdentity = {
        actorAddress: payment.payer,
        qieId: `${payment.payer.slice(0, 10).toLowerCase()}.qie`,
      };
      try {
        const verdict = await deps.complianceService.evaluateDealCompliance(
          resolvedDeal,
          agentIdentity.actorAddress,
          deps.qiePassAdapter
        );
        if (!verdict.passed) {
          return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
        }
        const idemKey =
          typeof req.headers["idempotency-key"] === "string"
            ? req.headers["idempotency-key"]
            : undefined;
        const result = deps.dealService.createDeal(
          resolvedDeal,
          agentIdentity,
          idemKey,
          "POST",
          "/api/x402/deals"
        );
        if (result.statusCode === 201) {
          deps.complianceService.recordAuditEvent(req.body.dealId, agentIdentity.actorAddress, "DEAL_CREATED_X402", {
            paymentRef: payment.paymentRef,
          });
        }
        return reply.code(result.statusCode).send({ ...result.body, x402PaymentRef: payment.paymentRef });
      } catch (err) {
        if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
        throw err;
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
