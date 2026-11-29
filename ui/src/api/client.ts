import { hexlify, randomBytes, sha256, toUtf8Bytes } from "ethers";

/** The two signer methods the API auth needs. An ethers Signer satisfies this. */
export interface RequestSigner {
  getAddress(): Promise<string>;
  signMessage(message: string): Promise<string>;
}

export interface ChartaClientConfig {
  baseUrl: string;
  apiKey: string;
  signer: RequestSigner;
  fetchFn?: typeof fetch;
}

export type LegRole = "ORIGINATOR" | "ACTOR" | "APPROVER" | "OBSERVER";

export interface ScopedLeg {
  legIndex: number;
  role: LegRole;
  title: string;
  actorQieId?: string;
  amountBaseUnits: string;
  approvalThreshold: number;
  declaredThreshold: number;
  transferApprovals?: Array<{ transferDigest: string; approvedBy: string[] }>;
  stealthEnvelope?: { stealthAddress: string; ephemeralPubKey: string; salt: string; commitment: string; nullifier: string };
  terms: Record<string, string>;
  merkleLeaf?: string;
  settledTxHash?: string | null;
  [key: string]: unknown;
}

export interface ScopedDealView {
  dealId: string;
  dealIdBytes32: string;
  dealRoot: string;
  expiresAt: number;
  status: string;
  viewerAddress: string;
  viewerQieId?: string;
  legs: ScopedLeg[];
}

/** Body of POST /api/deals. The UI passes the user's JSON through; the API validates it. */
export interface DealSummary {
  dealId: string;
  status: string;
  totalAmountBaseUnits: string;
  expiresAt: number;
  createdAt: string;
}

export interface BusinessProfile {
  qieId: string;
  actorAddress: string;
  legalName: string;
  jurisdiction: string;
  operatorVerifiedAt: string | null;
  [key: string]: unknown;
}

export interface CreateDealInput {
  dealId: string;
  dealSalt?: string;
  expiresAt: number;
  requireVerifiedKyc?: boolean;
  legs: unknown[];
}

export interface CreateDealResponse {
  dealId: string;
  dealIdBytes32: string;
  dealSalt: string;
  dealRoot: string;
  expiresAt?: number;
  totalAmountBaseUnits?: string;
  commitments: string[];
  legThresholds: number[];
  [key: string]: unknown;
}

export interface RelayClaimPayload {
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
  deadline: number;
  signature: string;
}

export class ChartaApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "ChartaApiError";
  }
}

export class ChartaClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: ChartaClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.fetchFn = config.fetchFn ?? ((...args) => fetch(...args));
  }

  private async signedHeaders(method: string, pathWithQuery: string, bodyText: string): Promise<Record<string, string>> {
    const timestamp = Date.now().toString();
    const nonce = hexlify(randomBytes(8));
    const bodySha256 = sha256(toUtf8Bytes(bodyText)).slice(2);
    const walletAddress = await this.config.signer.getAddress();
    // Readable text so the wallet shows what is being signed. The API still accepts the older QIE-DEAL-API format.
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
    return {
      ...(this.config.apiKey ? { "x-api-key": this.config.apiKey } : {}),
      "x-wallet-address": walletAddress,
      "x-wallet-signature": await this.config.signer.signMessage(message),
      "x-auth-timestamp": timestamp,
      "x-auth-nonce": nonce,
    };
  }

  private async request<T>(method: string, pathWithQuery: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    // Serialize once. The hash and the bytes sent are the same string.
    const bodyText = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      ...(await this.signedHeaders(method, pathWithQuery, bodyText ?? "")),
      ...(bodyText !== undefined ? { "content-type": "application/json" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    };
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${pathWithQuery}`, { method, headers, body: bodyText });
    } catch {
      throw new ChartaApiError(0, "Could not reach the API. Check the URL and that the API allows this origin (CORS_ALLOWED_ORIGINS).");
    }
    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      payload = undefined;
    }
    if (!res.ok) {
      const msg = (payload as { error?: unknown } | undefined)?.error;
      throw new ChartaApiError(res.status, typeof msg === "string" ? msg : `Request failed (${res.status})`);
    }
    return payload as T;
  }

  listDeals(): Promise<{ deals: DealSummary[]; total: number }> {
    return this.request("GET", "/api/deals?limit=100");
  }

  getView(dealId: string): Promise<ScopedDealView> {
    return this.request("GET", `/api/deals/${encodeURIComponent(dealId)}/view`);
  }

  createDeal(input: CreateDealInput, idempotencyKey?: string): Promise<CreateDealResponse> {
    return this.request("POST", "/api/deals", input, idempotencyKey);
  }

  relayClaim(dealId: string, payload: RelayClaimPayload): Promise<{ txHash: string }> {
    return this.request("POST", `/api/deals/${encodeURIComponent(dealId)}/relay-claim`, payload);
  }

  getReceipt(dealId: string, legIndex: number): Promise<Record<string, unknown>> {
    return this.request("GET", `/api/deals/${encodeURIComponent(dealId)}/receipt?legIndex=${legIndex}`);
  }

  establishBusiness(input: { qieId: string; legalName: string; jurisdiction: string; spendingPubKey: string }): Promise<BusinessProfile> {
    return this.request("POST", "/api/orgs/establish", input);
  }

  resolveQieId(qieId: string): Promise<BusinessProfile> {
    return this.request("GET", `/api/qie-id/${encodeURIComponent(qieId)}`);
  }

  issueApiKey(actorAddress: string, qieId: string, role: "ORG_ADMIN" | "OPERATOR" | "AUDITOR" | "ERP_SERVICE"): Promise<{ keyId: string; rawApiKey: string; role: string }> {
    return this.request("POST", "/api/orgs/keys", { actorAddress, qieId, role });
  }

  listApiKeys(): Promise<{ keys: Array<{ keyId: string; role?: string; revoked?: boolean; createdAt?: string }> }> {
    return this.request("GET", "/api/orgs/keys");
  }
}
