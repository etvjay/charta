import { AbiCoder, SigningKey, getAddress, getBytes, hexlify, keccak256, concat, toBeHex, toUtf8Bytes } from "ethers";
import { poseidon2, poseidon5 } from "poseidon-lite";

const CODER = AbiCoder.defaultAbiCoder();
const ab = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);
const HKDF_INFO = ab(toUtf8Bytes("QIE-ENCRYPTED-NOTE-V1"));

export interface Note {
  dealId: string;
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
  /** Spend secret. Whoever holds it can spend the note. */
  secret: string;
}

export interface NotePayload {
  dealId: string;
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
  /** Spend secret. Whoever holds it can spend the note. */
  secret: string;
}

const b32 = (n: bigint) => toBeHex(n, 32);

/** 31 random bytes as a decimal string, so it fits the BN254 scalar field. */
export function randomFieldElement(): string {
  return BigInt(hexlify(crypto.getRandomValues(new Uint8Array(31)))).toString();
}

export function randomDealSalt(): string {
  return hexlify(crypto.getRandomValues(new Uint8Array(32)));
}

/** Same derivation as the vault: keccak256(abi.encode(creator, salt)) with the low 3 bits dropped. */
export function computeDealId(creator: string, dealSalt: string): string {
  return b32(BigInt(keccak256(CODER.encode(["address", "bytes32"], [getAddress(creator), dealSalt]))) >> 3n);
}

export function noteCommitment(n: Pick<Note, "dealId" | "legIndex" | "stealthAddress" | "amountBaseUnits" | "salt">): string {
  return b32(poseidon5([BigInt(n.dealId), BigInt(n.legIndex), BigInt(n.stealthAddress), BigInt(n.amountBaseUnits), BigInt(n.salt)]));
}

export function noteNullifier(commitment: string, secret: string): string {
  return b32(poseidon2([BigInt(commitment), BigInt(secret)]));
}

/** Matches the vault: keccak256(abi.encode(bytes, bytes)) with the low 3 bits dropped. */
export function notesHash(enc0: string, enc1: string): bigint {
  return BigInt(keccak256(CODER.encode(["bytes", "bytes"], [enc0, enc1]))) >> 3n;
}

async function aesKey(sharedSecretHex: string, usage: KeyUsage): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", ab(getBytes(sharedSecretHex)), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: HKDF_INFO },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [usage]
  );
}

/** secp256k1 ECDH + HKDF-SHA256 + AES-256-GCM. Packed as [33-byte ephemeral key | 12-byte iv | 16-byte tag | ciphertext]. */
export async function encryptNote(recipientPubKey: string, payload: NotePayload): Promise<string> {
  const ephemeral = new SigningKey(hexlify(crypto.getRandomValues(new Uint8Array(32))));
  const key = await aesKey(ephemeral.computeSharedSecret(recipientPubKey), "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, ab(toUtf8Bytes(JSON.stringify(payload)))));
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  return hexlify(concat([getBytes(ephemeral.compressedPublicKey), iv, tag, ciphertext]));
}

export async function decryptNote(recipientPrivKey: string, packedHex: string): Promise<NotePayload> {
  const bytes = getBytes(packedHex);
  if (bytes.length < 33 + 12 + 16 + 2) throw new Error("Invalid encrypted note envelope length");
  const ephemeralPub = hexlify(bytes.subarray(0, 33));
  const iv = bytes.subarray(33, 45);
  const tag = bytes.subarray(45, 61);
  const ciphertext = bytes.subarray(61);
  const key = await aesKey(new SigningKey(recipientPrivKey).computeSharedSecret(ephemeralPub), "decrypt");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ab(iv) }, key, ab(getBytes(concat([ciphertext, tag]))));
  return JSON.parse(new TextDecoder().decode(plain)) as NotePayload;
}
