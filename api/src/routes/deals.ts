import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiKeyIdentity, CreateDealInput } from "../domain/types.js";
import type { DbClient } from "../db/client.js";
import { verifyDualFactorAuth, AuthError, issueSessionToken, type SessionConfig } from "../auth/dualFactorAuth.js";
import { ApiKeyService, type ManagedApiKey, type OrgRole } from "../auth/apiKeyService.js";
import { RateLimiter } from "../middleware/rateLimiter.js";
import { DealService, HttpError } from "../services/dealService.js";
import { ReceiptService } from "../services/receiptService.js";
import { WebhookService, WebhookConfigError, type WebhookEventType } from "../services/webhookService.js";
import { WebhookTargetError } from "../net/webhookTarget.js";
import { ComplianceService } from "../services/complianceService.js";
import { QieIdService } from "../services/qieIdService.js";
import { requireX402Payment, settleX402Payment, type X402Config } from "../middleware/x402.js";
import type { IRelayerAdapter } from "../services/chainSyncService.js";
import { QiedexAdapter } from "../adapters/qiedexAdapter.js";
import type { IQiePassAdapter } from "../adapters/qiePassAdapter.js";
import { parsePain001ToDeal, type Pain001ActorMapping } from "../adapters/pain001Parser.js";

const EVM_ADDRESS_SCHEMA = { type: "string", pattern: "^0x[a-fA-F0-9]{40}$" };

/** Fixed client message for relayer or RPC failures. The underlying error is never sent. */
const RELAYER_UNAVAILABLE_MESSAGE = "Relayer temporarily unavailable";

/**
 * Sends an error that carries a client status (HttpError, or any error with a 4xx statusCode).
 * Returns null for anything else, so the caller rethrows and the app-level handler returns a generic 500.
 */
function sendClientError(reply: FastifyReply, err: unknown): FastifyReply | null {
  if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === "number" && status >= 400 && status <= 499) {
    return reply.code(status).send({ error: (err as Error).message });
  }
  return null;
}

/**
 * Runs one relayer call. An HttpError keeps its status. Any other failure (RPC, network, unknown)
 * becomes a fixed 503 without detail. Returns undefined when the reply has already been sent.
 */
async function callRelayer<T>(req: FastifyRequest, reply: FastifyReply, call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof HttpError) {
      reply.code(err.statusCode).send({ error: err.message });
      return undefined;
    }
    req.log.warn("relayer call failed");
    reply.code(503).send({ error: RELAYER_UNAVAILABLE_MESSAGE });
    return undefined;
  }
}

function idempotencyKeyOf(req: FastifyRequest): string | undefined {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" ? raw : undefined;
}

// API-created legs commit with keccak256 (stealth envelopes), which the JoinSplit circuit cannot verify.
// Keep the relay off until legs can be created with Poseidon commitments, so the relayer never sends a
// transaction that would always revert.
const JOINSPLIT_RELAY_ENABLED = false;
const JOINSPLIT_RELAY_DISABLED_MESSAGE =
  "Confidential JoinSplit relay is disabled: this API creates legs with keccak256 commitments, which the JoinSplit circuit cannot verify. Payouts use claimToStealthBySig.";

const createDealSchema = {
  body: {
    type: "object",
    required: ["dealId", "expiresAt", "legs"],
    properties: {
      dealId: { type: "string", minLength: 3, maxLength: 64 },
      dealSalt: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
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
            observerAddresses: { type: "array", maxItems: 64, items: EVM_ADDRESS_SCHEMA },
            amountBaseUnits: { type: "string", pattern: "^(0|[1-9][0-9]{0,14})$" },
            approvalThreshold: { type: "integer", minimum: 1, maximum: 255 },
            approverAddresses: { type: "array", maxItems: 16, items: EVM_ADDRESS_SCHEMA },
            terms: { type: "object", additionalProperties: { type: "string" } },
            encryptedTermsBlob: { type: "string" },
            sealedTerms: {
              type: "object",
              required: ["v", "groups"],
              additionalProperties: false,
              properties: {
                v: { type: "integer", enum: [1] },
                groups: {
                  type: "array",
                  maxItems: 32,
                  items: {
                    type: "object",
                    required: ["id", "ct", "iv", "wraps"],
                    additionalProperties: false,
                    properties: {
                      id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,32}$" },
                      ct: { type: "string", pattern: "^0x([a-fA-F0-9]{2})*$", maxLength: 65538 },
                      iv: { type: "string", pattern: "^0x[a-fA-F0-9]{24}$" },
                      wraps: {
                        type: "array",
                        maxItems: 64,
                        items: {
                          type: "object",
                          required: ["to", "wrap"],
                          additionalProperties: false,
                          properties: {
                            to: EVM_ADDRESS_SCHEMA,
                            wrap: { type: "string", pattern: "^0x([a-fA-F0-9]{2})*$", maxLength: 514 },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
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
      dealSalt: { type: "string", pattern: "^0x[a-fA-F0-9]{64}$" },
      expiresAt: { type: "integer", minimum: 1 },
      requireVerifiedKyc: { type: "boolean" },
      actorMapping: { type: "object" },
    },
  },
};

const WEBHOOK_EVENT_TYPES = ["deal.funded", "leg.approved", "leg.settled", "deal.expired"];

const webhookSchema = {
  body: {
    type: "object",
    required: ["url", "events"],
    properties: {
      url: { type: "string", minLength: 1, maxLength: 2048 },
      events: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        uniqueItems: true,
        items: { type: "string", enum: WEBHOOK_EVENT_TYPES },
      },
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
  db: DbClient;
  /** Lowercased addresses allowed to verify QIE IDs. Empty means nobody. */
  verifierAddresses?: string[];
  /** Accept a wallet signature with no API key, as a limited OPERATOR. Off unless set. */
  walletOnlyAuth?: boolean;
  session?: SessionConfig;
}

async function authenticateAndRateLimit(
  req: FastifyRequest,
  reply: FastifyReply,
  deps: RouteDeps,
  allowedRoles?: OrgRole[],
  allowSession = true
): Promise<ManagedApiKey | null> {
  try {
    const ipRl = await deps.rateLimiter.consume(`ip:${req.ip}`);
    if (!ipRl.allowed) {
      reply.code(429).header("Retry-After", String(ipRl.retryAfterSec)).send({
        error: "Rate limit exceeded",
      });
      return null;
    }
    const caller = await verifyDualFactorAuth(req, deps.apiKeyService, deps.db, allowedRoles, { walletOnly: deps.walletOnlyAuth, session: deps.session, allowSession });
    const rl = await deps.rateLimiter.consume(caller.keyId);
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

/**
 * Onboarding routes accept ORG_ADMIN keys and wallet-only callers. A wallet-only caller is the only OPERATOR
 * allowed in: an issued OPERATOR key must not gain admin routes. The handlers still bind every action to the
 * caller's own address.
 */
async function authenticateOnboarding(req: FastifyRequest, reply: FastifyReply, deps: RouteDeps) {
  const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"], false);
  if (!caller) return null;
  if (caller.role === "OPERATOR" && !caller.keyId.startsWith("wallet:")) {
    reply.code(403).send({ error: "Forbidden: role OPERATOR lacks permission" });
    return null;
  }
  return caller;
}

export function registerDealRoutes(app: FastifyInstance, deps: RouteDeps) {
  // One signature starts a session. The token then replaces per-request signatures on ordinary routes. Onboarding routes and
  // API-key callers still sign every request.
  app.post("/api/auth/session", async (req, reply) => {
    if (!deps.walletOnlyAuth || !deps.session) return reply.code(403).send({ error: "Wallet sessions are not enabled on this API" });
    const caller = await authenticateAndRateLimit(req, reply, deps, undefined, false);
    if (!caller) return;
    if (!caller.keyId.startsWith("wallet:")) return reply.code(403).send({ error: "Sessions are for wallet-only callers" });
    return reply.code(200).send(issueSessionToken(deps.session, caller.actorAddress));
  });

  // Org API Key Management
  app.post<{ Body: { actorAddress: string; qieId: string; role: OrgRole } }>(
    "/api/orgs/keys",
    { schema: issueKeySchema },
    async (req, reply) => {
      const caller = await authenticateOnboarding(req, reply, deps);
      if (!caller) return;
      const { actorAddress, qieId, role } = req.body;
      if (actorAddress.toLowerCase() !== caller.actorAddress.toLowerCase()) {
        return reply.code(403).send({ error: "ORG_ADMIN may only issue keys for their own organization address" });
      }
      // The qieId must be an established profile bound to the caller's address. Otherwise a key could carry another organization's name.
      const profile = await deps.qieIdService.resolveQieId(qieId);
      if (!profile || profile.actorAddress.toLowerCase() !== caller.actorAddress.toLowerCase()) {
        return reply.code(403).send({ error: "qieId must be an established QIE ID bound to the caller's address" });
      }
      // Self-serve callers get a key only after a verifier has verified the QIE ID. ORG_ADMIN keys already passed that gate.
      if (caller.role === "OPERATOR" && profile.operatorVerifiedAt === null) {
        return reply.code(403).send({ error: "QIE ID must be verified by a verifier before a key can be issued" });
      }
      const issued = await deps.apiKeyService.issueKey(actorAddress, profile.qieId, role);
      return reply.code(201).send(issued);
    }
  );

  app.get("/api/orgs/keys", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps, undefined, false);
    if (!caller) return;
    return reply.code(200).send({ keys: await deps.apiKeyService.listKeysForActor(caller.actorAddress) });
  });

  app.delete<{ Params: { keyId: string } }>("/api/orgs/keys/:keyId", async (req, reply) => {
    const caller = await authenticateOnboarding(req, reply, deps);
    if (!caller) return;
    const ok = await deps.apiKeyService.revokeKey(req.params.keyId, caller.actorAddress);
    if (!ok) return reply.code(404).send({ error: "API key not found or not owned by caller" });
    return reply.code(200).send({ revoked: true, keyId: req.params.keyId });
  });

  // Deal Listing & Creation
  app.get<{ Querystring: { status?: string; limit?: string; offset?: string } }>(
    "/api/deals",
    async (req, reply) => {
      const caller = await authenticateAndRateLimit(req, reply, deps);
      if (!caller) return;
      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      return reply
        .code(200)
        .send(await deps.dealService.listDealsForActor(caller, req.query.status, limit, offset));
    }
  );

  app.post<{ Body: CreateDealInput }>(
    "/api/deals",
    { schema: createDealSchema },
    async (req, reply) => {
      const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR", "ERP_SERVICE"]);
      if (!caller) return;
      try {
        const resolvedDeal = await deps.qieIdService.resolveDealLegs(req.body);
        const idemKey = idempotencyKeyOf(req);
        // Validation, idempotent replay, and duplicate checks run before compliance, so a rejected or replayed request writes no audit rows.
        const replay = await deps.dealService.precheckCreate(resolvedDeal, caller, idemKey, "POST", "/api/deals");
        if (replay) return reply.code(replay.statusCode).send(replay.body);
        const verdict = await deps.complianceService.evaluateDealCompliance(
          resolvedDeal,
          caller.actorAddress,
          deps.qiePassAdapter
        );
        if (!verdict.passed) {
          return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
        }
        const result = await deps.dealService.createDeal(resolvedDeal, caller, idemKey, "POST", "/api/deals");
        return reply.code(result.statusCode).send(result.body);
      } catch (err) {
        const sent = sendClientError(reply, err);
        if (sent) return sent;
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
      dealSalt?: string;
    };
  }>("/api/deals/from-pain001", { schema: pain001Schema }, async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR", "ERP_SERVICE"]);
    if (!caller) return;
    try {
      const parsed = parsePain001ToDeal(req.body.xml, req.body.actorMapping, req.body.expiresAt);
      if (req.body.requireVerifiedKyc !== undefined) {
        parsed.requireVerifiedKyc = req.body.requireVerifiedKyc;
      }
      if (req.body.dealSalt !== undefined) {
        parsed.dealSalt = req.body.dealSalt;
      }
      // Same checks as the JSON path: leg resolution and address rules, then caps and duplicates, all before compliance.
      const resolvedDeal = await deps.qieIdService.resolveDealLegs(parsed);
      const idemKey = idempotencyKeyOf(req);
      const replay = await deps.dealService.precheckCreate(resolvedDeal, caller, idemKey, "POST", "/api/deals/from-pain001");
      if (replay) return reply.code(replay.statusCode).send(replay.body);
      const verdict = await deps.complianceService.evaluateDealCompliance(
        resolvedDeal,
        caller.actorAddress,
        deps.qiePassAdapter
      );
      if (!verdict.passed) {
        return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
      }
      const result = await deps.dealService.createDeal(resolvedDeal, caller, idemKey, "POST", "/api/deals/from-pain001");
      if (result.statusCode === 201) {
        await deps.complianceService.recordAuditEvent(resolvedDeal.dealId, caller.actorAddress, "DEAL_CREATED_PAIN001", {
          travelRuleTriggered: verdict.travelRuleTriggered,
        });
      }
      return reply.code(result.statusCode).send(result.body);
    } catch (err) {
      const sent = sendClientError(reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  // Scoped Views & Receipts
  app.get<{ Params: { id: string } }>("/api/deals/:id/view", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      const view = await deps.dealService.getScopedView(req.params.id, caller);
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
    const caller = await authenticateAndRateLimit(req, reply, deps);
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
      const receipt = await deps.receiptService.generateScopedReceipt(req.params.id, legIndex, caller);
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
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    const relayer = deps.relayerAdapter;
    if (!relayer) {
      return reply.code(503).send({ error: "Relayer adapter not configured" });
    }
    try {
      const view = await deps.dealService.getScopedView(req.params.id, caller);
      const targetLeg = view.legs.find((l) => l.legIndex === req.body.legIndex);
      if (!targetLeg || (targetLeg.role !== "ACTOR" && targetLeg.role !== "ORIGINATOR")) {
        return reply.code(403).send({ error: "Caller is not authorized to relay claims for this leg" });
      }
      const deal = await deps.dealService.getDealRecord(req.params.id);
      const res = await callRelayer(req, reply, () =>
        relayer.relayClaimToStealth({
          dealIdBytes32: deal.dealIdBytes32,
          legIndex: req.body.legIndex,
          stealthAddress: req.body.stealthAddress,
          amountBaseUnits: req.body.amountBaseUnits,
          salt: req.body.salt,
          actorAddress: caller.actorAddress,
          deadline: req.body.deadline,
          signature: req.body.signature,
        })
      );
      if (res === undefined) return reply;
      return reply.code(200).send(res);
    } catch (err) {
      const sent = sendClientError(reply, err);
      if (sent) return sent;
      throw err;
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
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    const relayer = deps.relayerAdapter;
    if (!relayer) {
      return reply.code(503).send({ error: "Relayer adapter not configured" });
    }
    try {
      const view = await deps.dealService.getScopedView(req.params.id, caller);
      const targetLeg = view.legs.find((l) => l.legIndex === req.body.legIndex);
      if (!targetLeg || (targetLeg.role !== "ACTOR" && targetLeg.role !== "ORIGINATOR")) {
        return reply.code(403).send({ error: "Caller is not authorized to relay JoinSplit for this leg" });
      }
      if (!JOINSPLIT_RELAY_ENABLED) {
        return reply.code(409).send({ error: JOINSPLIT_RELAY_DISABLED_MESSAGE });
      }
      const deal = await deps.dealService.getDealRecord(req.params.id);
      const res = await callRelayer(req, reply, () =>
        relayer.relayJoinSplit({
          dealIdBytes32: deal.dealIdBytes32,
          legIndex: req.body.legIndex,
          inCommitment: req.body.inCommitment,
          inNullifier: req.body.inNullifier,
          outCommitments: req.body.outCommitments,
          encryptedNotes: req.body.encryptedNotes,
          proof: req.body.proof,
        })
      );
      if (res === undefined) return reply;
      return reply.code(200).send(res);
    } catch (err) {
      const sent = sendClientError(reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  // QIE ID Business Establishment & Lookup
  app.post<{
    Body: { qieId: string; legalName: string; jurisdiction: string; spendingPubKey: string };
  }>("/api/orgs/establish", { schema: establishBusinessSchema }, async (req, reply) => {
    const caller = await authenticateOnboarding(req, reply, deps);
    if (!caller) return;
    try {
      const kycVerified = deps.qiePassAdapter
        ? await deps.qiePassAdapter.isVerified(caller.actorAddress)
        : false;
      const profile = await deps.qieIdService.establishBusiness({
        qieId: req.body.qieId,
        actorAddress: caller.actorAddress,
        legalName: req.body.legalName,
        jurisdiction: req.body.jurisdiction,
        spendingPubKey: req.body.spendingPubKey,
        kycVerified,
      });
      await deps.complianceService.recordAuditEvent(`org:${profile.qieId}`, caller.actorAddress, "BUSINESS_ESTABLISHED", {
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
    const caller = await authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    const profile = await deps.qieIdService.resolveQieId(req.params.qieId);
    if (!profile) return reply.code(404).send({ error: "QIE ID not established" });
    return reply.code(200).send(profile);
  });

  // Operator verification. Only verified QIE IDs may receive payouts (deal legs that name them).
  app.post<{ Params: { qieId: string } }>("/api/qie-id/:qieId/verify", async (req, reply) => {
    const caller = await authenticateOnboarding(req, reply, deps);
    if (!caller) return;
    const verifiers = (deps.verifierAddresses ?? []).map((address) => address.toLowerCase());
    if (!verifiers.includes(caller.actorAddress.toLowerCase())) {
      return reply.code(403).send({ error: "Not authorized to verify QIE IDs" });
    }
    try {
      const profile = await deps.qieIdService.verifyBusiness(req.params.qieId, caller.actorAddress);
      await deps.complianceService.recordAuditEvent(`org:${profile.qieId}`, caller.actorAddress, "BUSINESS_VERIFIED", {
        verifier: caller.actorAddress,
      });
      return reply.code(200).send(profile);
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  // Webhooks
  app.post<{ Body: { url: string; events: WebhookEventType[] } }>(
    "/api/webhooks",
    { schema: webhookSchema },
    async (req, reply) => {
      const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE"]);
      if (!caller) return;
      try {
        const sub = await deps.webhookService.registerWebhook(caller.actorAddress, req.body.url, req.body.events);
        return reply.code(201).send(sub);
      } catch (err) {
        if (err instanceof WebhookConfigError) {
          return reply.code(503).send({ error: "Webhook registration is temporarily unavailable" });
        }
        if (err instanceof WebhookTargetError) return reply.code(400).send({ error: err.message });
        const sent = sendClientError(reply, err);
        if (sent) return sent;
        throw err;
      }
    }
  );

  app.get("/api/webhooks", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE", "AUDITOR"]);
    if (!caller) return;
    return reply.code(200).send({ webhooks: await deps.webhookService.listWebhooks(caller.actorAddress) });
  });

  app.delete<{ Params: { webhookId: string } }>("/api/webhooks/:webhookId", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "ERP_SERVICE"]);
    if (!caller) return;
    const ok = await deps.webhookService.revokeWebhook(req.params.webhookId, caller.actorAddress);
    if (!ok) return reply.code(404).send({ error: "Webhook not found or not owned by caller" });
    return reply.code(200).send({ revoked: true, webhookId: req.params.webhookId });
  });

  // RESTful Deal Resource & Lifecycle
  app.get<{ Params: { id: string } }>("/api/deals/:id", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      // Enforce scoped access before returning deal metadata
      await deps.dealService.getScopedView(req.params.id, caller);
      const deal = await deps.dealService.getDealRecord(req.params.id);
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
    const caller = await authenticateAndRateLimit(req, reply, deps, ["ORG_ADMIN", "OPERATOR"]);
    if (!caller) return;
    try {
      // Non-participants get the same 404 as a missing deal.
      await deps.dealService.getScopedView(req.params.id, caller);
      const deal = await deps.dealService.getDealRecord(req.params.id);
      if (deal.originatorAddress.toLowerCase() !== caller.actorAddress.toLowerCase()) {
        return reply.code(403).send({ error: "Only deal originator may cancel a DRAFT deal" });
      }
      if (deal.status !== "DRAFT") {
        return reply.code(409).send({ error: `Cannot cancel deal in status ${deal.status}` });
      }
      // Conditional write: a deal funded after the read above is not cancelled.
      const res = await deps.db.run("UPDATE deals SET status = 'CANCELLED' WHERE deal_id = ? AND status = 'DRAFT'", [
        deal.dealId,
      ]);
      if (res.changes === 0) {
        const current = await deps.dealService.getDealRecord(req.params.id);
        return reply.code(409).send({ error: `Cannot cancel deal in status ${current.status}` });
      }
      await deps.complianceService.recordAuditEvent(deal.dealId, caller.actorAddress, "DEAL_CANCELLED", {});
      return reply.code(200).send({ dealId: deal.dealId, status: "CANCELLED" });
    } catch (err) {
      const sent = sendClientError(reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  // Compliance Audit Trail & Dossier
  app.get<{ Params: { id: string } }>("/api/compliance/deals/:id/audit-trail", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      await deps.dealService.getScopedView(req.params.id, caller);
      const deal = await deps.dealService.getDealRecord(req.params.id);
      const isOrig = deal.originatorAddress.toLowerCase() === caller.actorAddress.toLowerCase();
      return reply.code(200).send({
        dealId: req.params.id,
        events: await deps.complianceService.getAuditTrail(req.params.id, isOrig),
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/compliance/deals/:id/report", async (req, reply) => {
    const caller = await authenticateAndRateLimit(req, reply, deps);
    if (!caller) return;
    try {
      const report = await deps.complianceService.generateComplianceReport(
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
      const ipRl = await deps.rateLimiter.consume(`ip:${req.ip}`);
      if (!ipRl.allowed) {
        return reply.code(429).header("Retry-After", String(ipRl.retryAfterSec)).send({
          error: "Rate limit exceeded",
        });
      }
      // The payment comes first, so the 402 challenge does not depend on QIE ID state.
      const payment = await requireX402Payment(
        req,
        reply,
        deps.db,
        deps.x402Config,
        "Create a Charta multiparty confidential deal sheet"
      );
      if (!payment) return;
      let resolvedDeal: CreateDealInput;
      try {
        resolvedDeal = await deps.qieIdService.resolveDealLegs(req.body);
      } catch (err) {
        // A leg failure releases the payment for reuse. The payer gets one generic message with no QIE ID detail.
        await settleX402Payment(deps.db, payment.paymentRef, payment.reservationId, "RELEASED");
        if (err instanceof HttpError) return reply.code(400).send({ error: "Invalid deal legs" });
        throw err;
      }

      const agentIdentity: ApiKeyIdentity = {
        actorAddress: payment.payer,
        qieId: `${payment.payer.slice(0, 10).toLowerCase()}.qie`,
      };
      // The payment stays RESERVED until the deal is created. Any other outcome releases it for reuse.
      let consumed = false;
      try {
        const idemKey = idempotencyKeyOf(req);
        const replay = await deps.dealService.precheckCreate(resolvedDeal, agentIdentity, idemKey, "POST", "/api/x402/deals");
        if (replay) {
          return reply.code(replay.statusCode).send({ ...replay.body, x402PaymentRef: payment.paymentRef });
        }
        const verdict = await deps.complianceService.evaluateDealCompliance(
          resolvedDeal,
          agentIdentity.actorAddress,
          deps.qiePassAdapter
        );
        if (!verdict.passed) {
          return reply.code(403).send({ error: verdict.reason ?? "Compliance policy rejected deal" });
        }
        // The payment is consumed in the same transaction as the deal. If the lease was lost, the deal rolls back.
        const result = await deps.dealService.createDeal(resolvedDeal, agentIdentity, idemKey, "POST", "/api/x402/deals", {
          beforeCommit: async (tx) => {
            const claimed = await tx.run(
              "UPDATE x402_payment_reservations SET status = 'CONSUMED' WHERE payment_ref = ? AND reservation_id = ? AND status = 'RESERVED'",
              [payment.paymentRef, payment.reservationId]
            );
            if (claimed.changes === 0) {
              throw new HttpError(409, "x402 reservation expired before the deal was confirmed");
            }
          },
        });
        if (result.statusCode !== 201) {
          return reply.code(result.statusCode).send({ ...result.body, x402PaymentRef: payment.paymentRef });
        }
        consumed = true;
        await deps.complianceService.recordAuditEvent(resolvedDeal.dealId, agentIdentity.actorAddress, "DEAL_CREATED_X402", {
          paymentRef: payment.paymentRef,
        });
        return reply.code(201).send({ ...result.body, x402PaymentRef: payment.paymentRef });
      } catch (err) {
        if (err instanceof HttpError) {
          return reply.code(err.statusCode).send({ error: err.message, x402PaymentRef: payment.paymentRef });
        }
        throw err;
      } finally {
        if (!consumed) {
          await settleX402Payment(deps.db, payment.paymentRef, payment.reservationId, "RELEASED");
        }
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
    const caller = await authenticateAndRateLimit(req, reply, deps);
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
      // Client errors from the adapter keep their status. Anything else is rethrown for the generic 500.
      if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
      throw err;
    }
  });
}
