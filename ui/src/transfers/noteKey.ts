import { SigningKey, keccak256, type Signer } from "ethers";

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
