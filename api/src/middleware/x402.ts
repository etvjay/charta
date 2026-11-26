import { Interface, JsonRpcProvider, verifyMessage } from "ethers";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { SqliteDb } from "../db/sqlite.js";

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
}

/**
 * Deterministic verifier for testing & local agent simulation.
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

/**
 * On-chain QIE EVM verifier checking a confirmed ERC-20 (QUSDC) Transfer log to `payTo`.
 */
export class EvmX402Verifier implements IX402Verifier {
  private readonly provider: JsonRpcProvider;

  constructor(rpcUrl: string) {
    this.provider = new JsonRpcProvider(rpcUrl);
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

    const receipt = await this.provider.getTransactionReceipt(parsed.txHash);
    if (!receipt || receipt.status !== 1) {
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
  db: SqliteDb,
  config: X402Config,
  description: string
): Promise<{ payer: string; paymentRef: string } | null> {
  const requirement: X402Requirement = {
    scheme: "exact",
    network: config.network,
    maxAmountRequired: config.priceBaseUnits,
    asset: config.asset,
    payTo: config.payTo,
    resource: req.url,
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

  const dup = db
    .prepare("SELECT payment_ref FROM x402_payments WHERE payment_ref = ?")
    .get(check.paymentRef) as { payment_ref: string } | undefined;
  if (dup) {
    reply.code(402).send({
      x402Version: 1,
      error: "x402 payment already redeemed",
      accepts: [requirement],
    });
    return null;
  }

  db.prepare(
    `INSERT INTO x402_payments (payment_ref, payer_address, resource, amount_base_units, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(check.paymentRef, check.payer, req.url, config.priceBaseUnits, new Date().toISOString());

  return { payer: check.payer, paymentRef: check.paymentRef };
}
