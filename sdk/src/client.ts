import { randomBytes } from "node:crypto";
import type { Signer } from "ethers";

export type OrgRole = "ORG_ADMIN" | "OPERATOR" | "AUDITOR" | "ERP_SERVICE";
export type DealStatus = "DRAFT" | "FUNDED" | "PARTIALLY_SETTLED" | "SETTLED" | "CANCELLED";
export type WebhookEventType = "deal.funded" | "leg.approved" | "leg.settled" | "deal.expired";

export interface QieClientConfig {
  baseUrl: string;
  apiKey: string;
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
  redactedFieldsForActor: string[];
  redactedFieldsForObserver: string[];
}

export interface CreateDealInput {
  dealId: string;
  expiresAt: number;
  requireVerifiedKyc?: boolean;
  legs: DealLegInput[];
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
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: QieClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private async signedHeaders(method: string, pathWithQuery: string): Promise<Record<string, string>> {
    const timestamp = Date.now().toString();
    const nonce = "0x" + randomBytes(8).toString("hex");
    const walletAddress = await this.config.signer.getAddress();
    const message = `QIE-DEAL-API:${method.toUpperCase()}:${pathWithQuery}:${timestamp}:${nonce}`;
    const signature = await this.config.signer.signMessage(message);

    return {
      "x-api-key": this.config.apiKey,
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
    const authHeaders = await this.signedHeaders(method, pathWithQuery);
    const headers: Record<string, string> = {
      ...authHeaders,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    };

    const res = await this.fetchFn(`${this.baseUrl}${pathWithQuery}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
    return this.request<Record<string, unknown>>(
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
    requireVerifiedKyc?: boolean
  ) {
    return this.request<Record<string, unknown>>(
      "POST",
      "/api/deals/from-pain001",
      {
        xml,
        expiresAt,
        actorMapping,
        ...(requireVerifiedKyc !== undefined ? { requireVerifiedKyc } : {}),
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
    return this.request<Record<string, unknown>>("POST", "/api/orgs/establish", input);
  }

  resolveQieId(qieId: string) {
    return this.request<Record<string, unknown>>("GET", `/api/qie-id/${encodeURIComponent(qieId)}`);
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
    const res = await this.fetchFn(`${this.baseUrl}/openapi.json`);
    if (!res.ok) throw new QieApiError(res.status, "Failed to fetch /openapi.json");
    return res.json() as Promise<Record<string, unknown>>;
  }
}

export { QieDealClient as ChartaClient };
