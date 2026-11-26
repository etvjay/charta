import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { SigningKey, getBytes, hexlify, concat } from "ethers";

export interface EncryptedNotePayload {
  dealId: string;
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
}

const HKDF_INFO = Buffer.from("QIE-ENCRYPTED-NOTE-V1", "utf8");

function deriveAesKey(sharedSecretHex: string): Buffer {
  const raw = hkdfSync("sha256", Buffer.from(getBytes(sharedSecretHex)), Buffer.alloc(32), HKDF_INFO, 32);
  return Buffer.from(raw);
}

/// @notice Encrypts a note payload for recipientPubKey using secp256k1 ECDH + HKDF-SHA256 + AES-256-GCM.
///         Packed format: [33-byte compressed ephemeralPubKey | 12-byte iv | 16-byte authTag | ciphertext]
export function encryptNoteEnvelope(
  recipientPubKey: string,
  payload: EncryptedNotePayload
): string {
  const ephemeral = new SigningKey(randomBytes(32));
  const sharedSecret = ephemeral.computeSharedSecret(recipientPubKey);
  const aesKey = deriveAesKey(sharedSecret);

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return hexlify(
    concat([
      getBytes(ephemeral.compressedPublicKey),
      iv,
      authTag,
      ciphertext,
    ])
  );
}

export function decryptNoteEnvelope(
  recipientPrivKey: string,
  packedHex: string
): EncryptedNotePayload {
  const bytes = Buffer.from(getBytes(packedHex));
  if (bytes.length < 33 + 12 + 16 + 2) {
    throw new Error("Invalid encrypted note envelope length");
  }

  const ephemeralPubKey = hexlify(bytes.subarray(0, 33));
  const iv = bytes.subarray(33, 45);
  const authTag = bytes.subarray(45, 61);
  const ciphertext = bytes.subarray(61);

  const recipientKey = new SigningKey(recipientPrivKey);
  const sharedSecret = recipientKey.computeSharedSecret(ephemeralPubKey);
  const aesKey = deriveAesKey(sharedSecret);

  const decipher = createDecipheriv("aes-256-gcm", aesKey, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8")) as EncryptedNotePayload;
}
