import type { ApiKeyIdentity } from "../domain/types.js";
import { DealService, HttpError } from "./dealService.js";
import { buildIso20022Camt054Xml, buildIso20022SummaryJson } from "../adapters/iso20022Exporter.js";

export function format6Decimals(baseUnits: string): string {
  const v = BigInt(baseUnits);
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, "0");
  return `${whole.toString()}.${frac}`;
}

export class ReceiptService {
  constructor(private readonly dealService: DealService) {}

  async generateScopedReceipt(dealId: string, legIndex: number, viewer: ApiKeyIdentity) {
    const view = await this.dealService.getScopedView(dealId, viewer);
    const leg = view.legs.find((l) => l.legIndex === legIndex);
    if (!leg) {
      throw new HttpError(403, `Forbidden: caller is not authorized for leg ${legIndex}`);
    }

    const stored = (await this.dealService.getAllStoredLegs(dealId)).find((l) => l.legIndex === legIndex);
    if (!stored) {
      throw new HttpError(404, `Leg ${legIndex} not found`);
    }

    const amountQusdc = format6Decimals(leg.amountBaseUnits);
    const timestampIso = new Date().toISOString();
    const isActor = leg.role === "ACTOR";
    const commitment = isActor ? stored.stealthEnvelope.commitment : "REDACTED_FOR_ROLE";
    const nullifier = isActor ? stored.stealthEnvelope.nullifier : "REDACTED_FOR_ROLE";

    const isoInput = {
      dealId: view.dealId,
      legIndex: leg.legIndex,
      title: leg.title,
      amountQusdc,
      commitment,
      nullifier,
      dealRoot: view.dealRoot,
      timestampIso,
    };

    return {
      json: {
        dealId: view.dealId,
        dealIdBytes32: view.dealIdBytes32,
        dealRoot: view.dealRoot,
        legIndex: leg.legIndex,
        role: leg.role,
        title: leg.title,
        amountBaseUnits: leg.amountBaseUnits,
        amountQusdc,
        commitment,
        nullifier,
        merkleLeaf: leg.merkleLeaf,
        merkleProof: leg.merkleProof,
        settledTxHash: leg.settledTxHash ?? null,
        iso20022Summary: buildIso20022SummaryJson(isoInput),
      },
      xml: buildIso20022Camt054Xml(isoInput),
    };
  }
}
