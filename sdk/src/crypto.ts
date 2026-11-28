import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AbiCoder, SigningKey, getAddress, getBytes, hexlify, keccak256, solidityPackedKeccak256, toBeHex, toUtf8Bytes } from "ethers";

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Derives the one-time stealth private key for an actor given their spending private key
 * and the leg's published ephemeral public key (ECDH secp256k1).
 */
export function deriveStealthPrivateKey(spendingPrivKey: string, ephemeralPubKey: string): string {
  const key = new SigningKey(spendingPrivKey);
  const sharedSecret = key.computeSharedSecret(ephemeralPubKey);
  const tweak = (BigInt(keccak256(sharedSecret)) % (SECP256K1_N - 1n)) + 1n;
  const spendScalar = BigInt(spendingPrivKey);
  const stealthScalar = (spendScalar + tweak) % SECP256K1_N;
  if (stealthScalar === 0n) {
    throw new Error("Derived stealth scalar is zero");
  }
  return "0x" + stealthScalar.toString(16).padStart(64, "0");
}

/**
 * Encrypts a confidential payload (e.g. note opening or client-side E2EE leg terms)
 * using ECDH secp256k1 + AES-256-GCM.
 */
export function encryptEnvelope(
  recipientPubKey: string,
  plaintext: string | Uint8Array
): string {
  const ephPriv = new SigningKey(randomBytes(32));
  const sharedSecret = ephPriv.computeSharedSecret(recipientPubKey);
  const symKey = getBytes(keccak256(sharedSecret));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", symKey, iv);
  const data = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : Buffer.from(plaintext);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ephPubCompressed = getBytes(ephPriv.compressedPublicKey); // 33 bytes

  return hexlify(Buffer.concat([Buffer.from(ephPubCompressed), iv, tag, ciphertext]));
}

/**
 * Decrypts an AES-256-GCM envelope produced by `encryptEnvelope`.
 */
export function decryptEnvelope(recipientPrivKey: string, envelopeHex: string): string {
  const raw = Buffer.from(getBytes(envelopeHex));
  if (raw.length < 33 + 12 + 16) {
    throw new Error("Encrypted envelope too short");
  }
  const ephPubCompressed = hexlify(raw.subarray(0, 33));
  const iv = raw.subarray(33, 45);
  const tag = raw.subarray(45, 61);
  const ciphertext = raw.subarray(61);

  const key = new SigningKey(recipientPrivKey);
  const sharedSecret = key.computeSharedSecret(ephPubCompressed);
  const symKey = getBytes(keccak256(sharedSecret));
  const decipher = createDecipheriv("aes-256-gcm", symKey, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

/**
 * Verifies a sorted-pair Keccak256 Merkle inclusion proof against a dealRoot.
 */
export function verifyMerkleProof(leaf: string, proof: string[], root: string): boolean {
  let computed = leaf.toLowerCase();
  for (const sibling of proof) {
    const sib = sibling.toLowerCase();
    computed =
      computed <= sib
        ? solidityPackedKeccak256(["bytes32", "bytes32"], [computed, sib]).toLowerCase()
        : solidityPackedKeccak256(["bytes32", "bytes32"], [sib, computed]).toLowerCase();
  }
  return computed === root.toLowerCase();
}

/**
 * Verifies an incoming QIE Business API webhook signature (`X-QIE-Signature-256`).
 */
export function verifyWebhookSignature(
  secret: string,
  timestampHeader: string,
  rawBody: string,
  signatureHeader: string
): boolean {
  const expected =
    "sha256=" + createHmac("sha256", secret).update(`${timestampHeader}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** A G1 point as produced by snarkjs (decimal strings, or [x, y, "1"] projective form). */
export type PlonkG1 = readonly [string | bigint | number, string | bigint | number, ...(string | bigint | number)[]];
export type PlonkScalar = string | bigint | number;

/** PLONK proof object as returned by snarkjs.plonk.fullProve. */
export interface PlonkProof {
  protocol?: string;
  curve?: string;
  A: PlonkG1;
  B: PlonkG1;
  C: PlonkG1;
  Z: PlonkG1;
  T1: PlonkG1;
  T2: PlonkG1;
  T3: PlonkG1;
  Wxi: PlonkG1;
  Wxiw: PlonkG1;
  eval_a: PlonkScalar;
  eval_b: PlonkScalar;
  eval_c: PlonkScalar;
  eval_s1: PlonkScalar;
  eval_s2: PlonkScalar;
  eval_zw: PlonkScalar;
}

const DEAL_ID_CODER = AbiCoder.defaultAbiCoder();

/**
 * DealId for a creator and salt, matching ConfidentialDealVault.computeDealId:
 * bytes32(uint256(keccak256(abi.encode(creator, dealSalt))) >> 3).
 * The top 3 bits are dropped so the id is below the BN254 scalar field.
 */
export function computeDealId(creator: string, dealSalt: string): string {
  const digest = BigInt(keccak256(DEAL_ID_CODER.encode(["address", "bytes32"], [getAddress(creator), dealSalt])));
  return toBeHex(digest >> 3n, 32);
}

/** Fresh random 32-byte deal salt (0x + 64 hex). The originator uses it with computeDealId. */
export function randomDealSalt(): string {
  return hexlify(randomBytes(32));
}

/**
 * Encodes a snarkjs PLONK proof for the vault's verifier adapters. The 24 words follow
 * snarkjs exportSolidityCallData: A, B, C, Z, T1, T2, T3, Wxi, Wxiw (x then y), then six
 * evaluations. The proof is abi.encode(uint256[24]), which is 768 bytes.
 */
export function encodePlonkProof(
  proof: PlonkProof,
  publicSignals: readonly PlonkScalar[]
): { proof: string; publicInputs: string[] } {
  const g1 = (p: PlonkG1): bigint[] => [BigInt(p[0]), BigInt(p[1])];
  const words: bigint[] = [
    ...g1(proof.A),
    ...g1(proof.B),
    ...g1(proof.C),
    ...g1(proof.Z),
    ...g1(proof.T1),
    ...g1(proof.T2),
    ...g1(proof.T3),
    ...g1(proof.Wxi),
    ...g1(proof.Wxiw),
    BigInt(proof.eval_a),
    BigInt(proof.eval_b),
    BigInt(proof.eval_c),
    BigInt(proof.eval_s1),
    BigInt(proof.eval_s2),
    BigInt(proof.eval_zw),
  ];
  return {
    proof: DEAL_ID_CODER.encode(["uint256[24]"], [words]),
    publicInputs: publicSignals.map((s) => toBeHex(BigInt(s), 32)),
  };
}

const JOINSPLIT_APPROVAL_TYPEHASH = keccak256(toUtf8Bytes("QIE-JOINSPLIT-APPROVAL-V1"));
const CLAIM_APPROVAL_TYPEHASH = keccak256(toUtf8Bytes("QIE-CLAIM-APPROVAL-V1"));

/** Inputs for {@link joinSplitApprovalDigest}. Matches the arguments of transferConfidentialNoteWithZKProof. */
export interface JoinSplitApprovalInput {
  /** 32-byte deal id (0x + 64 hex). */
  dealId: string;
  /** Leg index, 0..255 (uint8). */
  legIndex: number;
  /** Input note commitment being spent. */
  inCommitment: string;
  /** Nullifier of the input note. */
  inNullifier: string;
  /** The two output note commitments. */
  outCommitments: [string, string];
  /** The two encrypted output notes, as dynamic bytes (0x-prefixed hex). */
  encryptedNotes: [string, string];
}

/**
 * Digest a signer approves (via approveTransfer) to authorize one exact JoinSplit transfer.
 * Matches ConfidentialDealVault.joinSplitApprovalDigest:
 * keccak256(abi.encode(keccak256("QIE-JOINSPLIT-APPROVAL-V1"), dealId, legIndex, inCommitment,
 * inNullifier, outCommitments[0], outCommitments[1], notesHash)), where
 * notesHash = bytes32(uint256(keccak256(abi.encode(encryptedNotes[0], encryptedNotes[1]))) >> 3).
 */
export function joinSplitApprovalDigest(input: JoinSplitApprovalInput): string {
  const notesHash = toBeHex(BigInt(keccak256(DEAL_ID_CODER.encode(["bytes", "bytes"], input.encryptedNotes))) >> 3n, 32);
  return keccak256(
    DEAL_ID_CODER.encode(
      ["bytes32", "bytes32", "uint8", "bytes32", "bytes32", "bytes32", "bytes32", "bytes32"],
      [
        JOINSPLIT_APPROVAL_TYPEHASH,
        input.dealId,
        input.legIndex,
        input.inCommitment,
        input.inNullifier,
        input.outCommitments[0],
        input.outCommitments[1],
        notesHash,
      ]
    )
  );
}

/** Inputs for {@link claimApprovalDigest}. Matches the arguments of claimToStealth and claimWithZKProof. */
export interface ClaimApprovalInput {
  /** 32-byte deal id (0x + 64 hex). */
  dealId: string;
  /** Leg index, 0..255 (uint8). */
  legIndex: number;
  /** Commitment being paid out. */
  commitment: string;
  /** Nullifier of the commitment. */
  nullifier: string;
  /** One-time stealth destination address. */
  stealthAddress: string;
  /** Amount in base units (uint256). */
  amount: bigint | number | string;
}

/**
 * Digest a signer approves (via approveTransfer) to authorize one claim to a stealth address.
 * Matches ConfidentialDealVault.claimApprovalDigest:
 * keccak256(abi.encode(keccak256("QIE-CLAIM-APPROVAL-V1"), dealId, legIndex, commitment, nullifier,
 * stealthAddress, amount)).
 */
export function claimApprovalDigest(input: ClaimApprovalInput): string {
  return keccak256(
    DEAL_ID_CODER.encode(
      ["bytes32", "bytes32", "uint8", "bytes32", "bytes32", "address", "uint256"],
      [
        CLAIM_APPROVAL_TYPEHASH,
        input.dealId,
        input.legIndex,
        input.commitment,
        input.nullifier,
        getAddress(input.stealthAddress),
        input.amount,
      ]
    )
  );
}
