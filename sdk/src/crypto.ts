import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SigningKey, getBytes, hexlify, keccak256, solidityPackedKeccak256 } from "ethers";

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
