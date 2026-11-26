export type DealStatus = "DRAFT" | "FUNDED" | "PARTIALLY_SETTLED" | "SETTLED" | "CANCELLED";

export interface ApiKeyIdentity {
  actorAddress: string;
  qieId: string;
}

export interface StealthEnvelope {
  stealthAddress: string;
  ephemeralPubKey: string;
  salt: string;
  commitment: string;
  nullifier: string;
}

export interface DealLegInput {
  legIndex: number;
  title: string;
  actorAddress: string;
  actorQieId?: string;
  actorSpendingPubKey: string;
  observerAddresses: string[];
  amountBaseUnits: string;
  approvalThreshold: number;
  approverAddresses: string[];
  terms: Record<string, string>;
  encryptedTermsBlob?: string;
  redactedFieldsForActor: string[];
  redactedFieldsForObserver: string[];
}

export interface StoredDealLeg extends DealLegInput {
  dealId: string;
  stealthEnvelope: StealthEnvelope;
  merkleLeaf: string;
  merkleProof: string[];
  approvedBy: string[];
  settledTxHash?: string;
}

export interface CreateDealInput {
  dealId: string;
  expiresAt: number;
  requireVerifiedKyc?: boolean;
  legs: DealLegInput[];
}

export interface DealRecord {
  dealId: string;
  dealIdBytes32: string;
  originatorAddress: string;
  originatorQieId: string;
  dealRoot: string;
  totalAmountBaseUnits: string;
  expiresAt: number;
  status: DealStatus;
  createdAt: string;
}

export interface ScopedLegView {
  legIndex: number;
  role: "ORIGINATOR" | "ACTOR" | "APPROVER" | "OBSERVER";
  title: string;
  actorQieId?: string;
  amountBaseUnits: string;
  approvalThreshold: number;
  approvedBy: string[];
  terms: Record<string, string>;
  encryptedTermsBlob?: string;
  stealthEnvelope?: StealthEnvelope;
  merkleLeaf: string;
  merkleProof: string[];
  settledTxHash?: string;
}

export interface ScopedDealView {
  dealId: string;
  dealIdBytes32: string;
  dealRoot: string;
  expiresAt: number;
  status: DealStatus;
  viewerAddress: string;
  viewerQieId: string;
  legs: ScopedLegView[];
}
