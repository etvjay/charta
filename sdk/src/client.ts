import { createHash, randomBytes } from "node:crypto";
import type { Signer } from "ethers";
import type { SealedTerms } from "./seal.js";

export type OrgRole = "ORG_ADMIN" | "OPERATOR" | "AUDITOR" | "ERP_SERVICE";
export type DealStatus = "DRAFT" | "FUNDED" | "PARTIALLY_SETTLED" | "SETTLED" | "CANCELLED";
export type WebhookEventType = "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired";

/** Where the hosted API publishes its current address. A client with no baseUrl reads it once. */
export const DEFAULT_CONFIG_URL = "https://pub-77ab7146484c426fb5bfa8c6cea99558.r2.dev/config.json";

export interface QieClientConfig {
  /** API address. Leave out to use the hosted API found through configUrl. */
  baseUrl?: string;
  /** Optional. A wallet signature alone is enough on APIs that allow wallet-only access. */
  apiKey?: string;
  /** Where to look up the hosted API address. Defaults to DEFAULT_CONFIG_URL. */
  configUrl?: string;
  /** Which hosted API to look up: "testnet" (default) or "mainnet". Ignored when baseUrl is set. */
  network?: "testnet" | "mainnet";
  signer: Signer;
  fetchFn?: typeof fetch;
}

export interface DealLegInput {
  legIndex: number;
  title: string;
  actorAddress?: string;
  actorQieId?: string;
  actorSpendingPubKey?: string;
  observerAddresses: string[];
  amountBaseUnits: string;
  approvalThreshold: number;
  approverAddresses: string[];
  terms: Record<string, string>;
  encryptedTermsBlob?: string;
  /** Client-sealed terms from sealLegTerms. When set, send terms: {} and a non-secret title such as "sealed". */
  sealedTerms?: SealedTerms;
  redactedFieldsForActor: string[];
  redactedFieldsForObserver: string[];
}

export interface CreateDealInput {
  dealId: string;
  /** Optional 32-byte salt (0x + 64 hex). The server generates one when absent. */
  dealSalt?: string;
  expiresAt: number;
  requireVerifiedKyc?: boolean;
  legs: DealLegInput[];
}

/** Response of POST /api/deals and POST /api/deals/from-pain001. */
export interface CreateDealResponse {
  dealId: string;
  /** The on-chain dealId. Pass it to createAndFundDeal with dealSalt. */
  dealIdBytes32: string;
  /** Salt the vault checks: dealIdBytes32 == computeDealId(originator, dealSalt). */
  dealSalt: string;
  [key: string]: unknown;
}

export interface Pain001ActorMapping {
  [creditorName: string]: {
    actorAddress: string;
    actorQieId?: string;
    actorSpendingPubKey: string;
    approverAddresses: string[];
    observerAddresses?: string[];
  };
}

/** Response of GET /api/qie-id/:qieId, POST /api/orgs/establish, and POST /api/qie-id/:qieId/verify. */
export interface QieBusinessProfile {
  qieId: string;
  actorAddress: string;
  legalName: string;
  jurisdiction: string;
  spendingPubKey: string;
  kycVerified: boolean;
  /** Null until an operator verifies the QIE ID. Deal legs that name an unverified QIE ID are rejected. */
  operatorVerifiedAt: string | null;
  createdAt: string;
}

export class QieApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly body?: unknown
  ) {
    super(message);
    this.name = "QieApiError";
  }
}

export class QieDealClient {
  private baseUrlPromise?: Promise<string>;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: QieClientConfig) {
    this.fetchFn = config.fetchFn ?? ((...a) => fetch(...a));
  }

  private resolveBaseUrl(): Promise<string> {
    this.baseUrlPromise ??= (async () => {
      if (this.config.baseUrl) return this.config.baseUrl.replace(/\/+$/, "");
      const url = this.config.configUrl ?? DEFAULT_CONFIG_URL;
      const mainnet = this.config.network === "mainnet";
      const fail = () =>
        new Error(
          mainnet
            ? `No hosted mainnet Charta API is listed at ${url}. Pass baseUrl for your own mainnet API.`
            : `Could not find the Charta API. Pass baseUrl, or check that ${url} is reachable.`
        );
      let apiUrl: unknown;
      try {
        const res = await this.fetchFn(url, { headers: { accept: "application/json" } });
        if (!res.ok) throw fail();
        const body = (await res.json()) as { apiUrl?: unknown; mainnetApiUrl?: unknown };
        apiUrl = mainnet ? body.mainnetApiUrl : body.apiUrl;
      } catch {
        throw fail();
      }
      if (typeof apiUrl !== "string" || !/^https?:\/\//i.test(apiUrl)) throw fail();
      return apiUrl.replace(/\/+$/, "");
    })();
    // A failed lookup should be retried on the next call.
    this.baseUrlPromise.catch(() => {
      this.baseUrlPromise = undefined;
    });
    return this.baseUrlPromise;
  }

  private async signedHeaders(method: string, pathWithQuery: string, bodyText: string): Promise<Record<string, string>> {
    const timestamp = Date.now().toString();
    const nonce = "0x" + randomBytes(8).toString("hex");
    const walletAddress = await this.config.signer.getAddress();
    // SPEC B: the body hash covers the exact bytes sent. An empty body hashes to SHA-256("").
    const bodySha256 = createHash("sha256").update(bodyText, "utf8").digest("hex");
    // Readable text so the wallet shows what is being signed. Needs charta-api 0.1.3 or newer.
    const message = [
      "Charta API request",
      "This signs in to the Charta API. It is not a transaction, costs nothing and moves no funds.",
      "",
      `Wallet: ${walletAddress.toLowerCase()}`,
      `Request: ${method.toUpperCase()} ${pathWithQuery}`,
      `Time: ${timestamp}`,
      `Nonce: ${nonce}`,
      `Body SHA-256: ${bodySha256}`,
    ].join("\n");
    const signature = await this.config.signer.signMessage(message);

    return {
      ...(this.config.apiKey ? { "x-api-key": this.config.apiKey } : {}),
      "x-wallet-address": walletAddress,
      "x-wallet-signature": signature,
      "x-auth-timestamp": timestamp,
      "x-auth-nonce": nonce,
    };
  }

  private async request<T>(
    method: string,
    pathWithQuery: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    expectText = false
  ): Promise<T> {
    // Serialize once. The hash and the sent body are the same bytes.
    const bodyText = body !== undefined ? JSON.stringify(body) : undefined;
    const authHeaders = await this.signedHeaders(method, pathWithQuery, bodyText ?? "");
    const headers: Record<string, string> = {
      ...authHeaders,
      ...(bodyText !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    };

    const res = await this.fetchFn(`${await this.resolveBaseUrl()}${pathWithQuery}`, {
      method,
      headers,
      body: bodyText,
    });

    if (!res.ok) {
      let errBody: unknown;
      try {
        errBody = await res.json();
      } catch {
        errBody = await res.text().catch(() => undefined);
      }
      throw new QieApiError(res.status, `QIE API ${method} ${pathWithQuery} failed (${res.status})`, errBody);
    }

    if (expectText) {
      return (await res.text()) as unknown as T;
    }
    return (await res.json()) as T;
  }

  // --- Deals ---

  createDeal(input: CreateDealInput, idempotencyKey?: string) {
    return this.request<CreateDealResponse>(
      "POST",
      "/api/deals",
      input,
      idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined
    );
  }

  createDealFromPain001(
    xml: string,
    expiresAt: number,
    actorMapping: Pain001ActorMapping,
    idempotencyKey?: string,
    requireVerifiedKyc?: boolean,
    dealSalt?: string
  ) {
    return this.request<CreateDealResponse>(
      "POST",
      "/api/deals/from-pain001",
      {
        xml,
        expiresAt,
        actorMapping,
        ...(requireVerifiedKyc !== undefined ? { requireVerifiedKyc } : {}),
        ...(dealSalt !== undefined ? { dealSalt } : {}),
      },
      idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined
    );
  }

  listDeals(params?: { status?: DealStatus; limit?: number; offset?: number }) {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const q = qs.toString();
    return this.request<{ total: number; limit: number; offset: number; deals: Record<string, unknown>[] }>(
      "GET",
      q ? `/api/deals?${q}` : "/api/deals"
    );
  }

  getScopedView(dealId: string) {
    return this.request<Record<string, unknown>>("GET", `/api/deals/${encodeURIComponent(dealId)}/view`);
  }

  getReceipt(dealId: string, legIndex: number) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/api/deals/${encodeURIComponent(dealId)}/receipt?legIndex=${legIndex}`
    );
  }

  getReceiptCamt054Xml(dealId: string, legIndex: number) {
    return this.request<string>(
      "GET",
      `/api/deals/${encodeURIComponent(dealId)}/receipt?legIndex=${legIndex}&format=xml`,
      undefined,
      undefined,
      true
    );
  }

  // --- Relayer ---

  relayClaim(
    dealId: string,
    payload: {
      legIndex: number;
      stealthAddress: string;
      amountBaseUnits: string;
      salt: string;
      deadline: number;
      signature: string;
    }
  ) {
    return this.request<{ txHash: string }>(
      "POST",
      `/api/deals/${encodeURIComponent(dealId)}/relay-claim`,
      payload
    );
  }

  relayJoinSplit(
    dealId: string,
    payload: {
      legIndex: number;
      inCommitment: string;
      inNullifier: string;
      outCommitments: [string, string];
      encryptedNotes: [string, string];
      proof: string;
    }
  ) {
    return this.request<{ txHash: string }>(
      "POST",
      `/api/deals/${encodeURIComponent(dealId)}/joinsplit`,
      payload
    );
  }

  // --- Org Keys & RBAC ---

  issueApiKey(actorAddress: string, qieId: string, role: OrgRole) {
    return this.request<{ keyId: string; rawApiKey: string; role: OrgRole }>(
      "POST",
      "/api/orgs/keys",
      { actorAddress, qieId, role }
    );
  }

  listApiKeys() {
    return this.request<{ keys: Record<string, unknown>[] }>("GET", "/api/orgs/keys");
  }

  revokeApiKey(keyId: string) {
    return this.request<{ revoked: boolean; keyId: string }>(
      "DELETE",
      `/api/orgs/keys/${encodeURIComponent(keyId)}`
    );
  }

  // --- QIE ID Business Establishment ---

  establishBusiness(input: {
    qieId: string;
    legalName: string;
    jurisdiction: string;
    spendingPubKey: string;
  }) {
    return this.request<QieBusinessProfile>("POST", "/api/orgs/establish", input);
  }

  resolveQieId(qieId: string) {
    return this.request<QieBusinessProfile>("GET", `/api/qie-id/${encodeURIComponent(qieId)}`);
  }

  /** Operator verification (ORG_ADMIN key whose address is in the server's QIE_VERIFIER_ADDRESSES). */
  verifyQieId(qieId: string) {
    return this.request<QieBusinessProfile>("POST", `/api/qie-id/${encodeURIComponent(qieId)}/verify`);
  }

  // --- Deals & Lifecycle ---

  getDeal(dealId: string) {
    return this.request<Record<string, unknown>>("GET", `/api/deals/${encodeURIComponent(dealId)}`);
  }

  cancelDeal(dealId: string) {
    return this.request<{ dealId: string; status: string }>(
      "POST",
      `/api/deals/${encodeURIComponent(dealId)}/cancel`
    );
  }

  // --- Compliance & Audit ---

  getAuditTrail(dealId: string) {
    return this.request<{ dealId: string; events: Record<string, unknown>[] }>(
      "GET",
      `/api/compliance/deals/${encodeURIComponent(dealId)}/audit-trail`
    );
  }

  getComplianceReport(dealId: string) {
    return this.request<Record<string, unknown>>(
      "GET",
      `/api/compliance/deals/${encodeURIComponent(dealId)}/report`
    );
  }

  // --- Webhooks & Quotes ---

  registerWebhook(url: string, events: WebhookEventType[]) {
    return this.request<{ webhookId: string; secret: string; url: string; events: WebhookEventType[] }>(
      "POST",
      "/api/webhooks",
      { url, events }
    );
  }

  listWebhooks() {
    return this.request<{ webhooks: Record<string, unknown>[] }>("GET", "/api/webhooks");
  }

  revokeWebhook(webhookId: string) {
    return this.request<{ revoked: boolean; webhookId: string }>(
      "DELETE",
      `/api/webhooks/${encodeURIComponent(webhookId)}`
    );
  }

  getQiedexQuote(params: {
    tokenIn: string;
    tokenOut: string;
    amountIn: string;
    slippageBps?: number;
    acceptHighImpact?: boolean;
  }) {
    const qs = new URLSearchParams({
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      amountIn: params.amountIn,
    });
    if (params.slippageBps !== undefined) qs.set("slippageBps", String(params.slippageBps));
    if (params.acceptHighImpact !== undefined) {
      qs.set("acceptHighImpact", String(params.acceptHighImpact));
    }
    return this.request<Record<string, unknown>>("GET", `/api/qiedex/quote?${qs.toString()}`);
  }

  async getOpenApiSpec() {
    const res = await this.fetchFn(`${await this.resolveBaseUrl()}/openapi.json`);
    if (!res.ok) throw new QieApiError(res.status, "Failed to fetch /openapi.json");
    return res.json() as Promise<Record<string, unknown>>;
  }
}

export { QieDealClient as ChartaClient };
