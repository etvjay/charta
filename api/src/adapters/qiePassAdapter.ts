import { createHmac } from "node:crypto";

export interface QiePassConfig {
  baseUrl: string;
  publicKey: string;
  apiSecret: string;
}

export interface QiePassRequestInput {
  identifier?: string;
  partnerUserRef?: string;
  requestedClaims: string[];
}

export class QiePassAdapter {
  constructor(
    private readonly config: QiePassConfig,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  buildHmacHeaders(timestampMs: number = Date.now()): Record<string, string> {
    const ts = String(timestampMs);
    const signature = createHmac("sha256", this.config.apiSecret)
      .update(this.config.publicKey + ts)
      .digest("hex");

    return {
      "X-Public-Key": this.config.publicKey,
      "X-Signature": signature,
      "X-Timestamp": ts,
      "Content-Type": "application/json",
    };
  }

  async createVerificationRequest(input: QiePassRequestInput): Promise<unknown> {
    const hasIdentifier = Boolean(input.identifier && input.identifier.trim().length > 0);
    const hasPartnerRef = Boolean(input.partnerUserRef && input.partnerUserRef.trim().length > 0);

    if (hasIdentifier === hasPartnerRef) {
      throw new Error("QIE Pass requires exactly one of identifier or partnerUserRef");
    }

    const payload = hasIdentifier
      ? { identifier: input.identifier!.trim(), requestedClaims: input.requestedClaims }
      : { partnerUserRef: input.partnerUserRef!.trim(), requestedClaims: input.requestedClaims };

    const res = await this.fetchFn(`${this.config.baseUrl}/partners/verification-requests`, {
      method: "POST",
      headers: this.buildHmacHeaders(),
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`QIE Pass request failed with status ${res.status}`);
    }
    return res.json();
  }
}
