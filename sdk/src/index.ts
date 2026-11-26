export {
  QieDealClient,
  QieApiError,
  type QieClientConfig,
  type CreateDealInput,
  type DealLegInput,
  type DealStatus,
  type OrgRole,
  type WebhookEventType,
  type Pain001ActorMapping,
} from "./client.js";

export {
  deriveStealthPrivateKey,
  encryptEnvelope,
  decryptEnvelope,
  verifyMerkleProof,
  verifyWebhookSignature,
} from "./crypto.js";
