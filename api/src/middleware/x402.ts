import { randomUUID } from "node:crypto";
import { Interface, JsonRpcProvider, verifyMessage } from "ethers";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { DbClient } from "../db/client.js";
import { bodySha256Hex } from "../auth/dualFactorAuth.js";

export interface X402Requirement {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  asset: string;
  payTo: string;
  resource: string;
  description: string;
}

export interface X402VerifyResult {
  valid: boolean;
  payer: string;
  paymentRef: string;
  reason?: string;
}

export interface IX402Verifier {
  verifyPayment(headerValue: string, requirement: X402Requirement): Promise<X402VerifyResult>;
}

export interface X402Config {
  payTo: string;
  asset: string;
  network: string;
  priceBaseUnits: string;
  verifier: IX402Verifier;
  /** Lease length for a RESERVED payment before it may be reclaimed. Default X402_RESERVATION_TTL_MS or 10 minutes. */
  reservationTtlMs?: number;
}

export interface X402ReservedPayment {
  payer: string;
  paymentRef: string;
  reservationId: string;
}

const DEFAULT_RESERVATION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MIN_CONFIRMATIONS = 12;

/** Minimum confirmations for an EVM x402 payment, from X402_MIN_CONFIRMATIONS (default 12). */
export function x402MinConfirmations(): number {
  const raw = process.env.X402_MIN_CONFIRMATIONS?.trim();
  if (!raw) return DEFAULT_MIN_CONFIRMATIONS;
  if (!/^\d+$/.test(raw)) throw new Error("X402_MIN_CONFIRMATIONS must be a non-negative integer");
  return Number(raw);
}

/**
 * The resource a payer signs for one request: the URL plus the SHA-256 of the exact body bytes.
 * Binding the body means a payment made for one body cannot be replayed with another body.
 */
export function x402Resource(url: string, rawBody: Buffer | undefined): string {
  return `${url}#body=${bodySha256Hex(rawBody)}`;
}

export function x402ReservationTtlMs(): number {
  const raw = process.env.X402_RESERVATION_TTL_MS?.trim();
  if (!raw) return DEFAULT_RESERVATION_TTL_MS;
  if (!/^\d+$/.test(raw)) throw new Error("X402_RESERVATION_TTL_MS must be a non-negative integer");
  return Number(raw);
}

/**
 * Inserts or reclaims the payment reference as RESERVED, in its own committed transaction, before
 * any work runs. Returns false when the reference is CONSUMED or holds a live (unexpired) RESERVED lease.
 */
export async function reserveX402Payment(
  db: DbClient,
  input: {
    paymentRef: string;
    payer: string;
    resource: string;
    amountBaseUnits: string;
    reservationId: string;
    ttlMs?: number;
  }
): Promise<boolean> {
  const now = Date.now();
  const ttl = input.ttlMs ?? x402ReservationTtlMs();
  return db.transaction(async (tx) => {
    await tx.lock("x402:" + input.paymentRef);
    // Reclaim: a RELEASED payment, or a RESERVED lease older than the window (crashed holder).
    const reclaimed = await tx.run(
      `UPDATE x402_payment_reservations
       SET status = 'RESERVED', reservation_id = ?, payer_address = ?, resource = ?, amount_base_units = ?, reserved_at_ms = ?
       WHERE payment_ref = ? AND (status = 'RELEASED' OR (status = 'RESERVED' AND reserved_at_ms <= ?))`,
      [input.reservationId, input.payer, input.resource, input.amountBaseUnits, now, input.paymentRef, now - ttl]
    );
    if (reclaimed.changes > 0) return true;
    const inserted = await tx.run(
      `INSERT INTO x402_payment_reservations (payment_ref, payer_address, resource, amount_base_units, status, reservation_id, reserved_at_ms)
       VALUES (?, ?, ?, ?, 'RESERVED', ?, ?)
       ON CONFLICT (payment_ref) DO NOTHING`,
      [input.paymentRef, input.payer, input.resource, input.amountBaseUnits, input.reservationId, now]
    );
    return inserted.changes > 0;
  });
}

/** Marks a reservation CONSUMED (work succeeded) or RELEASED (work failed). False if the lease was lost. */
export async function settleX402Payment(
  db: DbClient,
  paymentRef: string,
  reservationId: string,
  outcome: "CONSUMED" | "RELEASED"
): Promise<boolean> {
  const res = await db.run(
    "UPDATE x402_payment_reservations SET status = ? WHERE payment_ref = ? AND reservation_id = ? AND status = 'RESERVED'",
    [outcome, paymentRef, reservationId]
  );
  return res.changes > 0;
}

/**
 * TEST-ONLY verifier for testing and local agent simulation. Do not use in production.
 * It checks only the JSON shape and the amount. It verifies no payer signature and no chain state.
 * Expects JSON (or base64 JSON) `{ payer, txHash, amountBaseUnits }`.
 */
export class StaticX402Verifier implements IX402Verifier {
  async verifyPayment(headerValue: string, requirement: X402Requirement): Promise<X402VerifyResult> {
    let parsed: { payer?: string; txHash?: string; amountBaseUnits?: string };
    try {
      const trimmed = headerValue.trim();
      const raw = trimmed.startsWith("{")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");
      parsed = JSON.parse(raw) as { payer?: string; txHash?: string; amountBaseUnits?: string };
    } catch {
      return { valid: false, payer: "", paymentRef: "", reason: "Malformed x402 payment header" };
    }

    if (
      !parsed.payer ||
      !/^0x[a-fA-F0-9]{40}$/.test(parsed.payer) ||
      !parsed.txHash ||
      !/^0x[a-fA-F0-9]{64}$/.test(parsed.txHash) ||
      !parsed.amountBaseUnits ||
      !/^\d+$/.test(parsed.amountBaseUnits)
    ) {
      return { valid: false, payer: "", paymentRef: "", reason: "Invalid payer, txHash, or amountBaseUnits" };
    }
    if (BigInt(parsed.amountBaseUnits) < BigInt(requirement.maxAmountRequired)) {
      return { valid: false, payer: parsed.payer, paymentRef: parsed.txHash, reason: "Insufficient x402 payment amount" };
    }
    return { valid: true, payer: parsed.payer, paymentRef: parsed.txHash };
  }
}

const ERC20_TRANSFER_IFACE = new Interface([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

/** A transaction receipt as the EVM verifier reads it. ethers receipts satisfy this shape. */
export interface X402ChainReceipt {
  status: number | null;
  blockNumber: number;
  logs: ReadonlyArray<{ address: string; topics: ReadonlyArray<string>; data: string }>;
}

/** The chain reads the EVM verifier needs. JsonRpcProvider satisfies it. Tests inject a fake. */
export interface X402ChainReader {
  getNetwork(): Promise<{ chainId: bigint }>;
  getBlockNumber(): Promise<number>;
  getTransactionReceipt(txHash: string): Promise<X402ChainReceipt | null>;
}

export interface EvmX402VerifierOptions {
  /** Confirmations required before a payment counts. Default X402_MIN_CONFIRMATIONS, or 12. */
  minConfirmations?: number;
  /** Chain reads. Defaults to a JsonRpcProvider for the rpcUrl argument. */
  provider?: X402ChainReader;
}

/**
 * On-chain QIE EVM verifier checking a confirmed ERC-20 (QUSDC) Transfer log to `payTo`.
 * It refuses a provider on another chain id and a transaction with too few confirmations.
 */
export class EvmX402Verifier implements IX402Verifier {
  private readonly provider: X402ChainReader;
  private readonly expectedChainId: bigint;
  private readonly minConfirmations: number;

  constructor(rpcUrl: string, expectedChainId: number, options: EvmX402VerifierOptions = {}) {
    if (!Number.isSafeInteger(expectedChainId) || expectedChainId <= 0) {
      throw new Error("expectedChainId must be a positive integer");
    }
    this.provider = options.provider ?? new JsonRpcProvider(rpcUrl);
    this.expectedChainId = BigInt(expectedChainId);
    this.minConfirmations = options.minConfirmations ?? x402MinConfirmations();
  }

  async verifyPayment(headerValue: string, requirement: X402Requirement): Promise<X402VerifyResult> {
    let parsed: { txHash?: string; signature?: string };
    try {
      const trimmed = headerValue.trim();
      const raw = trimmed.startsWith("{")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");
      parsed = JSON.parse(raw) as { txHash?: string; signature?: string };
    } catch {
      return { valid: false, payer: "", paymentRef: "", reason: "Malformed x402 payment header" };
    }

    if (
      !parsed.txHash ||
      !/^0x[a-fA-F0-9]{64}$/.test(parsed.txHash) ||
      !parsed.signature
    ) {
      return { valid: false, payer: "", paymentRef: "", reason: "Valid txHash and payer signature required" };
    }

    let recoveredPayer: string;
    try {
      recoveredPayer = verifyMessage(`CHARTA-X402:${requirement.resource}:${parsed.txHash}`, parsed.signature);
    } catch {
      return { valid: false, payer: "", paymentRef: parsed.txHash, reason: "Malformed x402 payer signature" };
    }

    const network = await this.provider.getNetwork();
    if (network.chainId !== this.expectedChainId) {
      return { valid: false, payer: "", paymentRef: parsed.txHash, reason: "RPC chain id does not match the expected chain" };
    }

    const receipt = await this.provider.getTransactionReceipt(parsed.txHash);
    if (!receipt || receipt.status !== 1) {
      return { valid: false, payer: "", paymentRef: parsed.txHash, reason: "Transaction not confirmed" };
    }
    const head = await this.provider.getBlockNumber();
    const confirmations = head - receipt.blockNumber + 1;
    if (confirmations < this.minConfirmations) {
      return { valid: false, payer: "", paymentRef: parsed.txHash, reason: "Transaction not confirmed" };
    }

    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== requirement.asset.toLowerCase()) continue;
      try {
        const ev = ERC20_TRANSFER_IFACE.parseLog({ topics: [...log.topics], data: log.data });
        if (
          ev &&
          ev.name === "Transfer" &&
          String(ev.args.from).toLowerCase() === recoveredPayer.toLowerCase() &&
          String(ev.args.to).toLowerCase() === requirement.payTo.toLowerCase() &&
          BigInt(ev.args.value) >= BigInt(requirement.maxAmountRequired)
        ) {
          return {
            valid: true,
            payer: String(ev.args.from),
            paymentRef: parsed.txHash,
          };
        }
      } catch {
        // ignore non-Transfer logs
      }
    }

    return { valid: false, payer: "", paymentRef: parsed.txHash, reason: "No matching QUSDC Transfer from signed payer found" };
  }
}

export async function requireX402Payment(
  req: FastifyRequest,
  reply: FastifyReply,
  db: DbClient,
  config: X402Config,
  description: string
): Promise<X402ReservedPayment | null> {
  const resource = x402Resource(req.url, req.rawBody);
  const requirement: X402Requirement = {
    scheme: "exact",
    network: config.network,
    maxAmountRequired: config.priceBaseUnits,
    asset: config.asset,
    payTo: config.payTo,
    resource,
    description,
  };

  const paymentHeader =
    (typeof req.headers["x-payment"] === "string" && req.headers["x-payment"]) ||
    (typeof req.headers["payment-signature"] === "string" && req.headers["payment-signature"]) ||
    null;

  if (!paymentHeader) {
    const encoded = Buffer.from(JSON.stringify({ x402Version: 1, accepts: [requirement] })).toString(
      "base64"
    );
    reply
      .code(402)
      .header("PAYMENT-REQUIRED", encoded)
      .send({
        x402Version: 1,
        error: "Payment Required",
        accepts: [requirement],
      });
    return null;
  }

  const check = await config.verifier.verifyPayment(paymentHeader, requirement);
  if (!check.valid) {
    reply.code(402).send({
      x402Version: 1,
      error: check.reason ?? "Invalid x402 payment",
      accepts: [requirement],
    });
    return null;
  }

  // Reserve before any work runs. The caller must settle it as CONSUMED or RELEASED.
  const reservationId = randomUUID();
  const reserved = await reserveX402Payment(db, {
    paymentRef: check.paymentRef,
    payer: check.payer,
    resource,
    amountBaseUnits: config.priceBaseUnits,
    reservationId,
    ttlMs: config.reservationTtlMs,
  });
  if (!reserved) {
    reply.code(402).send({
      x402Version: 1,
      error: "x402 payment already redeemed or in use",
      accepts: [requirement],
    });
    return null;
  }

  return { payer: check.payer, paymentRef: check.paymentRef, reservationId };
}
