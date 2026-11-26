import type { CreateDealInput, DealLegInput } from "../domain/types.js";

function extractTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = xml.match(re);
  return m ? m[1].trim() : null;
}

function extractAllBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
  return xml.match(re) ?? [];
}

function decimalTo6BaseUnits(amountStr: string): string {
  const clean = amountStr.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) {
    throw new Error(`Invalid decimal amount in pain.001: ${clean}`);
  }
  const [whole, frac = ""] = clean.split(".");
  const scaled = BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  if (scaled <= 0n) throw new Error("pain.001 amount must be positive");
  return scaled.toString();
}

export interface Pain001ActorMapping {
  actorAddress: string;
  actorSpendingPubKey: string;
  actorQieId?: string;
  approverAddresses?: string[];
  observerAddresses?: string[];
}

/// @notice Parses ISO 20022 pain.001.001.03 / .09 XML into a canonical CreateDealInput.
export function parsePain001ToDeal(
  xml: string,
  actorMapping: Record<string, Pain001ActorMapping>,
  expiresAt: number
): CreateDealInput {
  if (xml.length > 512_000) {
    throw new Error("pain.001 XML exceeds maximum size of 512KB");
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error("XML DTD/ENTITY declarations are forbidden");
  }

  const msgId = extractTag(xml, "MsgId");
  if (!msgId || msgId.length < 3) {
    throw new Error("Missing or invalid MsgId in pain.001");
  }

  const txBlocks = extractAllBlocks(xml, "CdtTrfTxInf");
  if (txBlocks.length === 0) {
    throw new Error("No CdtTrfTxInf payment instructions found in pain.001");
  }

  const legs: DealLegInput[] = txBlocks.map((block, idx) => {
    const endToEndId = extractTag(block, "EndToEndId") ?? `LEG-${idx}`;
    const instdAmt = extractTag(block, "InstdAmt");
    if (!instdAmt) throw new Error(`Missing InstdAmt in leg ${idx}`);
    const amountBaseUnits = decimalTo6BaseUnits(instdAmt);

    const cdtrBlock = extractTag(block, "Cdtr") ?? "";
    const cdtrName = extractTag(cdtrBlock, "Nm") ?? `Counterparty-${idx}`;
    const ustrd = extractTag(block, "Ustrd") ?? endToEndId;

    const mapped = actorMapping[cdtrName] ?? actorMapping["default"];
    if (!mapped) {
      throw new Error(`No wallet/pubKey mapping provided for creditor "${cdtrName}"`);
    }

    return {
      legIndex: idx,
      title: `${cdtrName}: ${ustrd}`,
      actorAddress: mapped.actorAddress,
      actorQieId: mapped.actorQieId,
      actorSpendingPubKey: mapped.actorSpendingPubKey,
      observerAddresses: mapped.observerAddresses ?? [],
      amountBaseUnits,
      approvalThreshold: 1,
      approverAddresses: mapped.approverAddresses?.length
        ? mapped.approverAddresses
        : [mapped.actorAddress],
      terms: {
        endToEndId,
        creditorName: cdtrName,
        remittanceInfo: ustrd,
        netPayout: `${(Number(amountBaseUnits) / 1e6).toFixed(2)} QUSDC`,
      },
      redactedFieldsForActor: [],
      redactedFieldsForObserver: ["remittanceInfo"],
    };
  });

  return {
    dealId: msgId.slice(0, 64),
    expiresAt,
    legs,
  };
}
