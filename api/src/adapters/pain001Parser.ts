import type { CreateDealInput, DealLegInput } from "../domain/types.js";
import { HttpError } from "../services/dealService.js";
import { assertDealLegBounds } from "../services/qieIdService.js";

/**
 * ASCII-only lowercase. Each character maps to one character, so an index found in the lowered copy is the same
 * index in the original. The tag names used here are ASCII, so matching the lowered copy is case-insensitive.
 */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

/**
 * The first `<tag ...>inner</tag>` in the document, trimmed, or null. It uses indexOf, not a regex, so it is linear:
 * once an opener has no closer, no later opener has one either.
 */
function extractTag(xml: string, tag: string): string | null {
  const lower = asciiLower(xml);
  const open = `<${asciiLower(tag)}`;
  const close = `</${asciiLower(tag)}>`;
  const start = lower.indexOf(open);
  if (start === -1) return null;
  const gt = xml.indexOf(">", start + open.length);
  if (gt === -1) return null;
  const closeAt = lower.indexOf(close, gt + 1);
  if (closeAt === -1) return null;
  return xml.slice(gt + 1, closeAt).trim();
}

/**
 * Every `<tag ...>...</tag>` block in order, case-insensitively and without overlap. An opener with no `>` or no
 * closer is a malformed document. Each search starts where the previous block ended, so the scan is linear.
 */
function extractAllBlocks(xml: string, tag: string): string[] {
  const lower = asciiLower(xml);
  const open = `<${asciiLower(tag)}`;
  const close = `</${asciiLower(tag)}>`;
  const blocks: string[] = [];
  let pos = 0;
  for (;;) {
    const start = lower.indexOf(open, pos);
    if (start === -1) return blocks;
    const gt = xml.indexOf(">", start + open.length);
    const closeAt = gt === -1 ? -1 : lower.indexOf(close, gt + 1);
    if (closeAt === -1) throw new HttpError(400, "Malformed pain.001");
    const end = closeAt + close.length;
    blocks.push(xml.slice(start, end));
    pos = end;
  }
}

/** Own keys only. A creditor named "constructor" or "__proto__" must not reach Object.prototype. */
function ownMapping(mapping: Record<string, Pain001ActorMapping>, key: string): Pain001ActorMapping | undefined {
  return Object.hasOwn(mapping, key) ? mapping[key] : undefined;
}

function decimalTo6BaseUnits(amountStr: string): string {
  const clean = amountStr.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) {
    throw new HttpError(400, `Invalid decimal amount in pain.001: ${clean}`);
  }
  const [whole, frac = ""] = clean.split(".");
  const scaled = BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  if (scaled <= 0n) throw new HttpError(400, "pain.001 amount must be positive");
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
/// Malformed input raises HttpError(400) with a client-safe message.
export function parsePain001ToDeal(
  xml: string,
  actorMapping: Record<string, Pain001ActorMapping>,
  expiresAt: number
): CreateDealInput {
  if (xml.length > 512_000) {
    throw new HttpError(400, "pain.001 XML exceeds maximum size of 512KB");
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new HttpError(400, "XML DTD/ENTITY declarations are forbidden");
  }

  const msgId = extractTag(xml, "MsgId");
  if (!msgId || msgId.length < 3) {
    throw new HttpError(400, "Missing or invalid MsgId in pain.001");
  }

  const txBlocks = extractAllBlocks(xml, "CdtTrfTxInf");
  if (txBlocks.length === 0) {
    throw new HttpError(400, "No CdtTrfTxInf payment instructions found in pain.001");
  }

  const legs: DealLegInput[] = txBlocks.map((block, idx) => {
    const endToEndId = extractTag(block, "EndToEndId") ?? `LEG-${idx}`;
    const instdAmt = extractTag(block, "InstdAmt");
    if (!instdAmt) throw new HttpError(400, `Missing InstdAmt in leg ${idx}`);
    const amountBaseUnits = decimalTo6BaseUnits(instdAmt);

    const cdtrBlock = extractTag(block, "Cdtr") ?? "";
    const cdtrName = extractTag(cdtrBlock, "Nm") ?? `Counterparty-${idx}`;
    const ustrd = extractTag(block, "Ustrd") ?? endToEndId;

    const mapped = ownMapping(actorMapping, cdtrName) ?? ownMapping(actorMapping, "default");
    if (!mapped) {
      throw new HttpError(400, `No wallet/pubKey mapping provided for creditor "${cdtrName}"`);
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

  // Same leg bounds as the JSON path, checked before any write.
  assertDealLegBounds(legs);

  return {
    dealId: msgId.slice(0, 64),
    expiresAt,
    legs,
  };
}
