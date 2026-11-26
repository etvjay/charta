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

export class QiedexAdapter {
  constructor(
    private readonly baseUrl: string = "https://api.dex.qie.digital",
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  async getQuote(params: QiedexQuoteParams): Promise<QiedexQuoteResponse> {
    const slippage = params.slippageBps ?? 50;
    if (!Number.isInteger(slippage) || slippage < 1 || slippage > 5000) {
      throw new Error("Slippage bps must be an integer between 1 and 5000");
    }

    const qs = new URLSearchParams({
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      amountIn: params.amountIn,
      slippageBps: String(slippage),
    });

    const res = await this.fetchFn(`${this.baseUrl}/quote?${qs.toString()}`);
    if (!res.ok) {
      throw new Error(`QIEDEX quote failed with status ${res.status}`);
    }

    const data = (await res.json()) as QiedexQuoteResponse;
    const impact = data.priceImpactPct !== undefined ? Number(data.priceImpactPct) : NaN;
    if (Number.isFinite(impact) && impact > 10 && !params.acceptHighImpact) {
      throw new Error(`QIEDEX price impact ${impact}% exceeds 10% safety limit`);
    }

    return data;
  }
}
