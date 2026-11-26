import type { CreateDealInput } from "./client.js";

export interface X402Requirement {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  asset: string;
  payTo: string;
  resource: string;
  description: string;
}

export interface X402Challenge {
  x402Version: number;
  accepts: X402Requirement[];
}

export type X402PayCallback = (requirement: X402Requirement) => Promise<{
  payer: string;
  txHash: string;
  amountBaseUnits: string;
}>;

/**
 * Wraps `POST /api/x402/deals` with automatic HTTP 402 challenge -> payment -> retry flow
 * for autonomous AI agents and metered developer integrations.
 */
export async function createDealWithX402(params: {
  baseUrl: string;
  deal: CreateDealInput;
  onPaymentRequired: X402PayCallback;
  idempotencyKey?: string;
  fetchFn?: typeof fetch;
}): Promise<Record<string, unknown>> {
  const fetchImpl = params.fetchFn ?? fetch;
  const url = `${params.baseUrl.replace(/\/+$/, "")}/api/x402/deals`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(params.idempotencyKey ? { "idempotency-key": params.idempotencyKey } : {}),
  };

  const firstRes = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(params.deal),
  });

  if (firstRes.status !== 402) {
    if (!firstRes.ok) {
      throw new Error(`x402 deal request failed with status ${firstRes.status}`);
    }
    return (await firstRes.json()) as Record<string, unknown>;
  }

  const challenge = (await firstRes.json()) as X402Challenge;
  const req = challenge.accepts?.[0];
  if (!req) {
    throw new Error("x402 402 response missing payment requirement");
  }

  const receipt = await params.onPaymentRequired(req);
  const paymentHeader = Buffer.from(JSON.stringify(receipt), "utf8").toString("base64");

  const retryRes = await fetchImpl(url, {
    method: "POST",
    headers: {
      ...headers,
      "x-payment": paymentHeader,
    },
    body: JSON.stringify(params.deal),
  });

  if (!retryRes.ok) {
    const errText = await retryRes.text().catch(() => "");
    throw new Error(`x402 paid retry failed (${retryRes.status}): ${errText}`);
  }
  return (await retryRes.json()) as Record<string, unknown>;
}
