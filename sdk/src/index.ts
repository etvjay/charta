export {
  ChartaClient,
  QieDealClient,
  QieApiError,
  DEFAULT_CONFIG_URL,
  type QieClientConfig,
  type CreateDealInput,
  type DealLegInput,
  type DealStatus,
  type OrgRole,
  type WebhookEventType,
  type Pain001ActorMapping,
  type CreateDealResponse,
  type QieBusinessProfile,
} from "./client.js";

export {
  deriveStealthPrivateKey,
  encryptEnvelope,
  decryptEnvelope,
  verifyMerkleProof,
  verifyWebhookSignature,
  computeDealId,
  randomDealSalt,
  encodePlonkProof,
  joinSplitApprovalDigest,
  claimApprovalDigest,
  type JoinSplitApprovalInput,
  type ClaimApprovalInput,
  type PlonkProof,
  type PlonkG1,
  type PlonkScalar,
} from "./crypto.js";

export {
  sealLegTerms,
  openSealedTerms,
  type SealedTerms,
  type SealedGroup,
  type SealedWrap,
  type SealLegTermsInput,
  type OpenSealedTermsContext,
} from "./seal.js";

export {
  createDealWithX402,
  type X402Challenge,
  type X402PayCallback,
  type X402Requirement,
} from "./x402.js";
