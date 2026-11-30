import { SigningKey, keccak256, solidityPackedKeccak256, type Signer } from "ethers";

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
