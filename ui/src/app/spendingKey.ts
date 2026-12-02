import { SigningKey, hashMessage, type Signer } from "ethers";

const MESSAGE = "Charta: derive my business public key. This signature is not a transaction and costs nothing.";

/** The same key in the uncompressed form the New deal form asks for (0x04, 130 hex characters). */
export async function spendingKeyForDeals(signer: Signer): Promise<string> {
  const signature = await signer.signMessage(MESSAGE);
  return SigningKey.computePublicKey(SigningKey.recoverPublicKey(hashMessage(MESSAGE), signature), false);
}

/** Recovers the wallet's compressed public key from one signature, so the browser never needs the private key. */
export async function spendingPubKeyFromSigner(signer: Signer): Promise<string> {
  const signature = await signer.signMessage(MESSAGE);
  return SigningKey.computePublicKey(SigningKey.recoverPublicKey(hashMessage(MESSAGE), signature), true);
}
