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
  transferApprovals?: unknown;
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

  private async signedHeaders(method: string, pathWithQuery: string): Promise<Record<string, string>> {
    const timestamp = Date.now().toString();
    const nonce = hexlify(randomBytes(8));
    const bodySha256 = sha256(toUtf8Bytes("")).slice(2);
    const message = `QIE-DEAL-API:${method}:${pathWithQuery}:${timestamp}:${nonce}:${bodySha256}`;
    return {
      "x-api-key": this.config.apiKey,
      "x-wallet-address": await this.config.signer.getAddress(),
      "x-wallet-signature": await this.config.signer.signMessage(message),
      "x-auth-timestamp": timestamp,
      "x-auth-nonce": nonce,
    };
  }

  private async get<T>(pathWithQuery: string): Promise<T> {
    const headers = await this.signedHeaders("GET", pathWithQuery);
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${pathWithQuery}`, { method: "GET", headers });
    } catch {
      throw new ChartaApiError(0, "Could not reach the API. Check the URL and that the API allows this origin (CORS_ALLOWED_ORIGINS).");
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      const msg = (body as { error?: unknown } | undefined)?.error;
      throw new ChartaApiError(res.status, typeof msg === "string" ? msg : `Request failed (${res.status})`);
    }
    return body as T;
  }

  getView(dealId: string): Promise<ScopedDealView> {
    return this.get(`/api/deals/${encodeURIComponent(dealId)}/view`);
  }
}
