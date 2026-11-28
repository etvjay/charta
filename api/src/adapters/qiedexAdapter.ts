import { HttpError } from "../services/dealService.js";

export interface QiedexQuoteParams {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  slippageBps?: number;
  acceptHighImpact?: boolean;
}

export interface QiedexQuoteResponse {
  amountOut: string;
  priceImpactPct?: number;
  router?: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const UNAVAILABLE = "QIEDEX quote unavailable";
/** Decimal amount (integer or with a fraction). Any other upstream value counts as unavailable. */
const AMOUNT_OUT_PATTERN = /^\d+(\.\d+)?$/;

export interface QiedexAdapterOptions {
  /** Upstream deadline in milliseconds (default 5000). */
  timeoutMs?: number;
}

/** Keeps only the fields the API returns. Null when amountOut is missing or malformed. */
function parseQuote(body: unknown): QiedexQuoteResponse | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = body as Record<string, unknown>;
  if (typeof raw.amountOut !== "string" || !AMOUNT_OUT_PATTERN.test(raw.amountOut)) return null;
  const quote: QiedexQuoteResponse = { amountOut: raw.amountOut };
  const impact =
    typeof raw.priceImpactPct === "string" && raw.priceImpactPct.trim() !== ""
      ? Number(raw.priceImpactPct)
      : raw.priceImpactPct;
  if (typeof impact === "number" && Number.isFinite(impact)) quote.priceImpactPct = impact;
  if (typeof raw.router === "string") quote.router = raw.router;
  return quote;
}

export class QiedexAdapter {
  constructor(
    private readonly baseUrl: string = "https://api.dex.qie.digital",
    private readonly fetchFn: typeof fetch = fetch,
    private readonly options: QiedexAdapterOptions = {}
  ) {}

  /** Upstream fetch with a deadline. The signal aborts the request, and the race also bounds a fetch that ignores it. */
  private async fetchWithDeadline(url: string): Promise<Response> {
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("QIEDEX request timed out")), timeoutMs);
    });
    try {
      return await Promise.race([this.fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) }), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Client errors (bad slippage, price impact over the limit) are HttpError 400 and 422. An upstream non-OK
   * status, a timeout, a network failure, or a malformed body is HttpError 503 with a fixed message, so the
   * upstream body is never echoed. The response carries only amountOut, priceImpactPct, and router.
   */
  async getQuote(params: QiedexQuoteParams): Promise<QiedexQuoteResponse> {
    const slippage = params.slippageBps ?? 50;
    if (!Number.isInteger(slippage) || slippage < 1 || slippage > 5000) {
      throw new HttpError(400, "Slippage bps must be an integer between 1 and 5000");
    }

    const qs = new URLSearchParams({
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      amountIn: params.amountIn,
      slippageBps: String(slippage),
    });

    let res: Response;
    try {
      res = await this.fetchWithDeadline(`${this.baseUrl}/quote?${qs.toString()}`);
    } catch {
      throw new HttpError(503, UNAVAILABLE);
    }
    if (!res.ok) {
      throw new HttpError(503, UNAVAILABLE);
    }

    let data: QiedexQuoteResponse | null;
    try {
      data = parseQuote(await res.json());
    } catch {
      data = null;
    }
    if (!data) {
      throw new HttpError(503, UNAVAILABLE);
    }

    const impact = data.priceImpactPct ?? NaN;
    if (Number.isFinite(impact) && impact > 10 && !params.acceptHighImpact) {
      throw new HttpError(422, `QIEDEX price impact ${impact}% exceeds 10% safety limit`);
    }

    return data;
  }
}
