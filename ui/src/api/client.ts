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
  /** Sign in once and reuse a session token. Off unless set. */
  useSessions?: boolean;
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

interface StoredSession {
  token: string;
  expiresAt: number;
}

/** Kept in memory only, per API address and wallet. null means the API does not offer sessions. */
const sessions = new Map<string, StoredSession | null>();
/** Key and QIE ID admin routes always need a fresh signature. */
const NEEDS_SIGNATURE = [/^\/api\/orgs\//, /^\/api\/auth\//, /^\/api\/qie-id\/[^/?]+\/verify/];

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

  private async sessionKey(): Promise<string> {
    return `${this.baseUrl}|${(await this.config.signer.getAddress()).toLowerCase()}`;
  }

  /** One wallet signature starts a session, so ordinary calls do not each ask the wallet to sign. */
  private async sessionHeaders(): Promise<Record<string, string> | null> {
    const key = await this.sessionKey();
    if (sessions.has(key)) {
      const s = sessions.get(key);
      if (s === null) return null;
      if (s && s.expiresAt - 30_000 > Date.now()) return { "x-session-token": s.token };
    }
    let res: Response;
    try {
      const headers = { ...(await this.signedHeaders("POST", "/api/auth/session", "{}")), "content-type": "application/json" };
      res = await this.fetchFn(`${this.baseUrl}/api/auth/session`, { method: "POST", headers, body: "{}" });
    } catch (err) {
      if (err instanceof ChartaApiError) throw err;
      return null;
    }
    if (!res.ok) {
      if (res.status === 403 || res.status === 404) sessions.set(key, null);
      return null;
    }
    const data = (await res.json().catch(() => null)) as StoredSession | null;
    if (!data?.token || typeof data.expiresAt !== "number") return null;
    sessions.set(key, data);
    return { "x-session-token": data.token };
  }

  private async request<T>(method: string, pathWithQuery: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    // Serialize once. The hash and the bytes sent are the same string.
    const bodyText = body !== undefined ? JSON.stringify(body) : undefined;
    const sessionAllowed = this.config.useSessions === true && !this.config.apiKey && !NEEDS_SIGNATURE.some((p) => p.test(pathWithQuery));
    const build = async (useSession: boolean): Promise<{ headers: Record<string, string>; usedSession: boolean }> => {
      const auth = useSession ? await this.sessionHeaders() : null;
      return {
        usedSession: auth !== null,
        headers: {
          ...(auth ?? (await this.signedHeaders(method, pathWithQuery, bodyText ?? ""))),
          ...(bodyText !== undefined ? { "content-type": "application/json" } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
      };
    };
    const send = async (headers: Record<string, string>): Promise<Response> => {
      try {
        return await this.fetchFn(`${this.baseUrl}${pathWithQuery}`, { method, headers, body: bodyText });
      } catch {
        throw new ChartaApiError(0, "Could not reach the API. Check the URL and that the API allows this origin (CORS_ALLOWED_ORIGINS).");
      }
    };
    let built = await build(sessionAllowed);
    let res = await send(built.headers);
    if (res.status === 401 && built.usedSession) {
      // The session ended, for example after an API restart. Sign in again once.
      sessions.delete(await this.sessionKey());
      built = await build(true);
      res = await send(built.headers);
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
