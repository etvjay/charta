import { SigningKey, concat, getBytes, keccak256, solidityPackedKeccak256, toUtf8Bytes, type Signer } from "ethers";

/** Opens the registry digest. Keep it in step with PUBLISH_DOMAIN in contracts/src/NoteKeyRegistry.sol. */
const REGISTRY_DOMAIN = "Charta note key registry v1";
/** Lowercase addresses that passed the two-signature check. Memory only, so a page reload checks again. */
const stableWallets = new Set<string>();

export interface NoteKey {
  privateKey: string;
  publicKey: string;
}

export function noteKeyMessage(address: string): string {
  return `Charta note key v1\n${address.toLowerCase()}\nSigning this creates the key that reads your confidential notes. Only sign it on a Charta page you trust.`;
}

/** Domain separation for the v2 derivation, so a v2 key is never a plain hash of its signature. */
const V2_DOMAIN = "charta/note-key/v2";

/** The v2 message. It names its purpose, and says it moves no funds. */
export function noteKeyMessageV2(address: string): string {
  return `Charta note key v2
${address.toLowerCase()}
Purpose: read and recover your confidential Charta notes. This does not authorize any transaction or move any funds.
Only sign this on a Charta page you trust.`;
}

export async function deriveNoteKeyV2(signer: Signer): Promise<NoteKey> {
  const signature = await signer.signMessage(noteKeyMessageV2(await signer.getAddress()));
  const privateKey = keccak256(concat([toUtf8Bytes(V2_DOMAIN), getBytes(signature)]));
  return { privateKey, publicKey: new SigningKey(privateKey).compressedPublicKey };
}

/** The current key signs and publishes. Legacy keys only read and recover what was made with them. */
export interface NoteKeyring {
  current: NoteKey;
  legacy: NoteKey[];
}

export async function deriveKeyring(signer: Signer): Promise<NoteKeyring> {
  const current = await deriveNoteKeyV2(signer);
  const legacy = await deriveNoteKey(signer);
  return { current, legacy: [legacy] };
}

/** Every private key in the ring, current first. */
export function ringPrivateKeys(ring: NoteKeyring): string[] {
  return [ring.current.privateKey, ...ring.legacy.map((k) => k.privateKey)];
}

/** The key comes from a signature, so the same wallet always gets the same key. ECDSA signatures from standard wallets are deterministic. */
export async function deriveNoteKey(signer: Signer): Promise<NoteKey> {
  const signature = await signer.signMessage(noteKeyMessage(await signer.getAddress()));
  const privateKey = keccak256(signature);
  return { privateKey, publicKey: new SigningKey(privateKey).compressedPublicKey };
}

/**
 * A wallet that signs the note message differently each time cannot hold a stable note key, so it is refused.
 * Signs the message twice. A wallet that passes is remembered for this page session.
 */
export async function assertStableSigning(signer: Signer): Promise<void> {
  const address = (await signer.getAddress()).toLowerCase();
  if (stableWallets.has(address)) return;
  const message = noteKeyMessage(address);
  const first = await signer.signMessage(message);
  const second = await signer.signMessage(message);
  if (first !== second) {
    throw new Error("This wallet signs differently each time, so it cannot hold confidential notes.");
  }
  stableWallets.add(address);
}

/** The digest the registry checks for a publish sent by `wallet`. */
export function registryDigest(chainId: number, registry: string, wallet: string): string {
  return solidityPackedKeccak256(["string", "uint256", "address", "address"], [REGISTRY_DOMAIN, chainId, registry, wallet]);
}

/** Signs the registry digest with the note key. The signature has no Ethereum message prefix, to match the contract. */
export function signRegistryPublish(
  privateKey: string,
  chainId: number,
  registry: string,
  wallet: string,
): { x: string; y: string; v: number; r: string; s: string } {
  const key = new SigningKey(privateKey);
  const signature = key.sign(registryDigest(chainId, registry, wallet));
  // publicKey is 0x04 || x || y (65 bytes).
  return {
    x: "0x" + key.publicKey.slice(4, 68),
    y: "0x" + key.publicKey.slice(68, 132),
    v: signature.v,
    r: signature.r,
    s: signature.s,
  };
}
