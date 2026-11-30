import { SigningKey, getAddress } from "ethers";

/** Version tag that starts every recipient card. */
export const CARD_PREFIX = "charta-card-v1";

const COMPRESSED_KEY = /^0x0[23][0-9a-f]{64}$/;
/** What a sender sees for any text that is not a card. It says what to paste. */
export const NOT_A_CARD = "Paste the card your recipient copied. It starts with charta-card-v1: and holds their wallet address and note key.";

/** Checks that a compressed key is a point on secp256k1. ethers refuses a point that is not on the curve. */
function isOnCurve(publicKey: string): boolean {
  try {
    SigningKey.computePublicKey(publicKey);
    return true;
  } catch {
    return false;
  }
}

/** The text a recipient gives a sender: their wallet and public note key, joined by colons. */
export function formatCard(wallet: string, publicKey: string): string {
  return `${CARD_PREFIX}:${getAddress(wallet)}:${publicKey.toLowerCase()}`;
}

/** Reads a card made by formatCard. Anything else is refused, including a key that is not a point on the curve. */
export function parseCard(text: string): { wallet: string; publicKey: string } {
  const parts = text.trim().split(":");
  if (parts.length !== 3 || parts[0] !== CARD_PREFIX || !COMPRESSED_KEY.test(parts[2]) || !isOnCurve(parts[2])) {
    throw new Error(NOT_A_CARD);
  }
  try {
    return { wallet: getAddress(parts[1]), publicKey: parts[2] };
  } catch {
    throw new Error(NOT_A_CARD);
  }
}
