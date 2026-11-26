export interface IsoReceiptInput {
  dealId: string;
  legIndex: number;
  title: string;
  amountQusdc: string;
  commitment: string;
  nullifier: string;
  dealRoot: string;
  timestampIso: string;
}

function escapeXml(raw: string): string {
  // Strip XML 1.0 disallowed control chars before entity escaping
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildIso20022SummaryJson(input: IsoReceiptInput) {
  return {
    messageType: "camt.054.001.08",
    network: "QIE-1990",
    currency: "QUSDC",
    dealId: input.dealId,
    legIndex: input.legIndex,
    amount: input.amountQusdc,
    endToEndId: `${input.dealId}-LEG-${input.legIndex}`,
    commitment: input.commitment,
    nullifier: input.nullifier,
    dealRoot: input.dealRoot,
    createdAt: input.timestampIso,
  };
}

export function buildIso20022Camt054Xml(input: IsoReceiptInput): string {
  const msgId = escapeXml(`${input.dealId}-L${input.legIndex}`);
  const title = escapeXml(input.title);
  const amount = escapeXml(input.amountQusdc);
  const commitment = escapeXml(input.commitment);
  const nullifier = escapeXml(input.nullifier);
  const ts = escapeXml(input.timestampIso);

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08">
  <BkToCstmrDbtCdtNtfctn>
    <GrpHdr>
      <MsgId>${msgId}</MsgId>
      <CreDtTm>${ts}</CreDtTm>
    </GrpHdr>
    <Ntfctn>
      <Id>${msgId}</Id>
      <Ntry>
        <Amt Ccy="QUSDC">${amount}</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <NtryDtls>
          <TxDtls>
            <Refs>
              <EndToEndId>${msgId}</EndToEndId>
              <TxId>${nullifier}</TxId>
            </Refs>
            <RmtInf>
              <Ustrd>${title} | Commitment:${commitment}</Ustrd>
            </RmtInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>
    </Ntfctn>
  </BkToCstmrDbtCdtNtfctn>
</Document>`;
}
