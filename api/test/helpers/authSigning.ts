import { createHash, randomBytes } from "node:crypto";
import { hexlify, type Wallet } from "ethers";

/** Body bytes exactly as the client sends them: empty for no body, raw string as-is, else JSON. */
export function serializeBody(body: unknown): string {
  if (body === undefined) return "";
  return typeof body === "string" ? body : JSON.stringify(body);
}

export function bodySha256Hex(bodyText: string): string {
  return createHash("sha256").update(Buffer.from(bodyText, "utf8")).digest("hex");
}

/** SPEC B signed message: QIE-DEAL-API:METHOD:url:timestamp:nonce:bodySha256. */
export function authMessage(
  method: string,
  url: string,
  timestamp: string,
  nonce: string,
  bodyText: string
): string {
  return `QIE-DEAL-API:${method.toUpperCase()}:${url}:${timestamp}:${nonce}:${bodySha256Hex(bodyText)}`;
}

export async function signAuthHeaders(
  wallet: Wallet,
  apiKey: string,
  method: string,
  url: string,
  body?: unknown,
  opts: { timestamp?: string; nonce?: string } = {}
): Promise<Record<string, string>> {
  const timestamp = opts.timestamp ?? Date.now().toString();
  const nonce = opts.nonce ?? hexlify(randomBytes(8));
  const signature = await wallet.signMessage(authMessage(method, url, timestamp, nonce, serializeBody(body)));
  return {
    "x-api-key": apiKey,
    "x-wallet-address": wallet.address,
    "x-wallet-signature": signature,
    "x-auth-timestamp": timestamp,
    "x-auth-nonce": nonce,
  };
}
