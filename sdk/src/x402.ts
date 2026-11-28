import { sha256, toUtf8Bytes } from "ethers";
import type { CreateDealInput } from "./client.js";

const X402_DEAL_PATH = "/api/x402/deals";

/**
 * The resource string a payer signs for one deal request: the path plus the SHA-256 (hex) of the exact
 * UTF-8 request body bytes, e.g. "/api/x402/deals#body=<64 hex chars>". Must match the server.
 */
function x402DealResource(body: string): string {
  return `${X402_DEAL_PATH}#body=${sha256(toUtf8Bytes(body)).slice(2)}`;
}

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
  /** EIP-191 signature by `payer` over `CHARTA-X402:${requirement.resource}:${txHash}`. The EVM verifier recovers the payer from it. */
  signature: string;
}>;

/**
 * Wraps `POST /api/x402/deals` with automatic HTTP 402 challenge -> payment -> retry flow
 * for autonomous AI agents and metered developer integrations.
 *
 * PROTOCOL CHANGE (x402 payment binding): the payment is bound to the request body.
 * - The resource a payer signs is `/api/x402/deals#body=<sha256 hex of the exact request body bytes>`.
 *   Previously it was the bare path `/api/x402/deals`, so one payment could be replayed with a different body.
 * - The payer signs the message `CHARTA-X402:${resource}:${txHash}` (EIP-191) with that resource.
 * - The callback returns that signature as `signature`. The EVM verifier rejects a receipt without it.
 * - This client sends `JSON.stringify(deal)` once and reuses those exact bytes for the challenge check,
 *   the payment, and the paid retry.
 * - Before paying, the client checks that the 402 challenge's resource equals the value it computed from the
 *   body it sends. On a mismatch it throws and does not call onPaymentRequired.
 */
export async function createDealWithX402(params: {
  baseUrl: string;
  deal: CreateDealInput;
  onPaymentRequired: X402PayCallback;
  idempotencyKey?: string;
  fetchFn?: typeof fetch;
}): Promise<Record<string, unknown>> {
  const fetchImpl = params.fetchFn ?? fetch;
  const url = `${params.baseUrl.replace(/\/+$/, "")}${X402_DEAL_PATH}`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(params.idempotencyKey ? { "idempotency-key": params.idempotencyKey } : {}),
  };
  const body = JSON.stringify(params.deal);
  const expectedResource = x402DealResource(body);

  const firstRes = await fetchImpl(url, {
    method: "POST",
    headers,
    body,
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
  if (req.resource !== expectedResource) {
    throw new Error("x402 challenge resource does not match the request body; payment refused");
  }

  const receipt = await params.onPaymentRequired(req);
  const paymentHeader = Buffer.from(JSON.stringify(receipt), "utf8").toString("base64");

  const retryRes = await fetchImpl(url, {
    method: "POST",
    headers: {
      ...headers,
      "x-payment": paymentHeader,
    },
    body,
  });

  if (!retryRes.ok) {
    const errText = await retryRes.text().catch(() => "");
    throw new Error(`x402 paid retry failed (${retryRes.status}): ${errText}`);
  }
  return (await retryRes.json()) as Record<string, unknown>;
}
