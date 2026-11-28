import { AbiCoder, hexlify, keccak256, randomBytes, toBeHex } from "ethers";

const abiCoder = AbiCoder.defaultAbiCoder();
const DEAL_SALT_RE = /^0x[0-9a-fA-F]{64}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** True for a 0x-prefixed 32-byte hex string (the dealSalt format). */
export function isDealSalt(value: unknown): value is string {
  return typeof value === "string" && DEAL_SALT_RE.test(value);
}

/** Fresh random 32-byte deal salt, lowercase 0x-hex. */
export function randomDealSalt(): string {
  return hexlify(randomBytes(32));
}

/**
 * Mirrors ConfidentialDealVault.computeDealId(creator, dealSalt):
 * bytes32(uint256(keccak256(abi.encode(creator, dealSalt))) >> 3).
 * The on-chain createAndFundDeal reverts unless dealId equals this value for msg.sender.
 */
export function computeDealId(creator: string, dealSalt: string): string {
  if (!EVM_ADDRESS_RE.test(creator)) {
    throw new Error("creator must be a 20-byte 0x-hex address");
  }
  if (!isDealSalt(dealSalt)) {
    throw new Error("dealSalt must be a 0x-prefixed 32-byte hex string");
  }
  const digest = keccak256(
    abiCoder.encode(["address", "bytes32"], [creator.toLowerCase(), dealSalt.toLowerCase()])
  );
  return toBeHex(BigInt(digest) >> 3n, 32);
}
