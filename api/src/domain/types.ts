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

export interface SealedWrap {
  to: string;
  wrap: string;
}

export interface SealedGroup {
  id: string;
  ct: string;
  iv: string;
  wraps: SealedWrap[];
}

/** Client-side encrypted terms. The API stores and forwards them without being able to read them. */
export interface SealedTerms {
  v: 1;
  groups: SealedGroup[];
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
  /** When present, terms is {} and title is a non-secret placeholder. */
  sealedTerms?: SealedTerms;
  redactedFieldsForActor: string[];
  redactedFieldsForObserver: string[];
}

/** Approvers of one transfer digest, in first-approval order. */
export interface TransferApproval {
  transferDigest: string;
  approvedBy: string[];
  /** Vault-authoritative approval count from the last chain read. Absent until the first read. */
  approvedByCount?: number;
}

export interface StoredDealLeg extends DealLegInput {
  dealId: string;
  stealthEnvelope: StealthEnvelope;
  merkleLeaf: string;
  merkleProof: string[];
  /** Absent on legacy rows, which read as no approvals. */
  transferApprovals?: TransferApproval[];
  settledTxHash?: string;
  /** The threshold the creator declared. approvalThreshold holds the vault value once a chain read has run. */
  declaredThreshold?: number;
}

export interface CreateDealInput {
  dealId: string;
  expiresAt: number;
  requireVerifiedKyc?: boolean;
  /** Optional 0x + 64 hex. Absent: the server generates 32 random bytes. */
  dealSalt?: string;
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
  dealSalt?: string;
}

export interface ScopedLegView {
  legIndex: number;
  role: "ORIGINATOR" | "ACTOR" | "APPROVER" | "OBSERVER";
  title: string;
  actorQieId?: string;
  amountBaseUnits: string;
  /** Vault threshold once a chain read has run; the creator's value before that. */
  approvalThreshold: number;
  /** The threshold the creator declared when the deal was created. */
  declaredThreshold?: number;
  transferApprovals: TransferApproval[];
  terms: Record<string, string>;
  encryptedTermsBlob?: string;
  /** Present for sealed legs, reduced to the groups and wraps addressed to the viewer. */
  sealedTerms?: SealedTerms;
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
