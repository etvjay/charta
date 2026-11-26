import { AbiCoder, SigningKey, computeAddress, keccak256, randomBytes, hexlify, toBeHex } from "ethers";
import type { StealthEnvelope } from "../domain/types.js";

const abiCoder = AbiCoder.defaultAbiCoder();
const SECP256K1_N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");

export function computeLegCommitment(
  dealIdBytes32: string,
  legIndex: number,
  stealthAddress: string,
  amountBaseUnits: string,
  salt: string
): string {
  return keccak256(
    abiCoder.encode(
      ["bytes32", "uint8", "address", "uint256", "bytes32"],
      [dealIdBytes32, legIndex, stealthAddress, BigInt(amountBaseUnits), salt]
    )
  );
}

export function computeNullifier(commitment: string, stealthAddress: string): string {
  return keccak256(
    abiCoder.encode(["bytes32", "address"], [commitment, stealthAddress])
  );
}

/// @notice Non-custodial ERC-5564-style stealth address derivation via secp256k1 EC point addition:
///         stealthPubKey = spendingPubKey + tweak * G.
///         Only the holder of spendingPrivKey can derive stealthPrivKey = (spendingPrivKey + tweak) mod n.
export function deriveStealthEnvelope(
  dealIdBytes32: string,
  legIndex: number,
  recipientSpendingPubKey: string,
  amountBaseUnits: string
): StealthEnvelope {
  const ephemeralKey = new SigningKey(randomBytes(32));
  const sharedSecret = ephemeralKey.computeSharedSecret(recipientSpendingPubKey);
  const tweakScalar = (BigInt(keccak256(sharedSecret)) % (SECP256K1_N - 1n)) + 1n;
  const tweakKey = new SigningKey(toBeHex(tweakScalar, 32));

  const stealthPubKey = SigningKey.addPoints(recipientSpendingPubKey, tweakKey.publicKey, false);
  const stealthAddress = computeAddress(stealthPubKey);
  const salt = hexlify(randomBytes(32));
  const commitment = computeLegCommitment(
    dealIdBytes32,
    legIndex,
    stealthAddress,
    amountBaseUnits,
    salt
  );
  const nullifier = computeNullifier(commitment, stealthAddress);

  return {
    stealthAddress,
    ephemeralPubKey: ephemeralKey.compressedPublicKey,
    salt,
    commitment,
    nullifier,
  };
}
