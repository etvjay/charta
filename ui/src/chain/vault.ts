import { Contract, ZeroHash, isAddress, isHexString, type Signer } from "ethers";
import type { CreateDealResponse } from "../api/client";
import { FALLBACK_GAS, gasArgs, officialFit, preflight, sendWithGasFallback, type GasOverrides } from "./preflight";

export interface ChainConfig {
  chainId: number;
  vault: string;
  token: string;
  /** First block that can hold a vault event. Discovery scans from here. */
  deployBlock?: number;
  /** NoteKeyRegistry address. Unset means card mode, with no on-chain key lookup. */
  noteKeyRegistry?: string;
}

export type ContractFactory = (address: string, abi: readonly string[], signer: Signer) => unknown;
const defaultFactory: ContractFactory = (address, abi, signer) => new Contract(address, abi, signer);

const TOKEN_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
] as const;

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds)",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest)",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt)",
  "function revokeMandate(bytes32 dealId, address actor)",
] as const;

interface TxLike {
  hash: string;
  wait(): Promise<unknown>;
}
interface TokenLike {
  approve(spender: string, amount: bigint, overrides?: { gasLimit: bigint }): Promise<TxLike>;
  allowance(owner: string, spender: string): Promise<bigint>;
}
interface VaultLike {
  createAndFundDeal(...args: unknown[]): Promise<TxLike>;
  approveTransfer(dealId: string, legIndex: number, digest: string, ...overrides: [GasOverrides] | []): Promise<TxLike>;
  grantMandate(dealId: string, actor: string, legMask: bigint, maxAmount: bigint, expiresAt: number, ...overrides: [GasOverrides] | []): Promise<TxLike>;
  revokeMandate(dealId: string, actor: string, ...overrides: [GasOverrides] | []): Promise<TxLike>;
}

interface Common {
  signer: Signer;
  config: ChainConfig;
  contractFactory?: ContractFactory;
}

export interface FundResult {
  approveTxHash?: string;
  fundTxHash: string;
}

/** Approves the vault for the deal total when needed, then funds. Both steps are wallet transactions. */
export async function fundDeal({
  signer,
  config,
  deal,
  contractFactory = defaultFactory,
}: Common & { deal: Partial<CreateDealResponse> }): Promise<FundResult> {
  if (!deal.commitments?.length || deal.commitments.length !== deal.legThresholds?.length) {
    throw new Error("The deal response is missing commitments or leg thresholds, so it cannot be funded.");
  }
  if (!deal.totalAmountBaseUnits || !/^\d+$/.test(deal.totalAmountBaseUnits)) {
    throw new Error("The deal response is missing the total amount.");
  }
  if (!deal.dealIdBytes32 || !deal.dealSalt || !deal.dealRoot || typeof deal.expiresAt !== "number") {
    throw new Error("The deal response is missing the deal id, salt, root, or expiry.");
  }
  await preflight(signer, config, [{ address: config.token, label: "QUSDC token" }, { address: config.vault, label: "Charta vault" }]);
  const total = BigInt(deal.totalAmountBaseUnits);
  const token = contractFactory(config.token, TOKEN_ABI, signer) as TokenLike;
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;

  let approveTxHash: string | undefined;
  const owner = await signer.getAddress();
  const allowance = await token.allowance(owner, config.vault);
  if (allowance < total) {
    const approveArgs = [config.vault, total] as const;
    const approveTx = await sendWithGasFallback(
      (o) => token.approve(...approveArgs, ...gasArgs(o)),
      FALLBACK_GAS.approve,
      officialFit(config.chainId, owner, config.token, TOKEN_ABI, "approve", approveArgs)
    );
    await approveTx.wait();
    approveTxHash = approveTx.hash;
  }
  const fundArgs = [deal.dealIdBytes32, deal.dealSalt, deal.dealRoot, total, deal.expiresAt, deal.commitments, deal.legThresholds] as const;
  const fundTx = await sendWithGasFallback(
    (o) => vault.createAndFundDeal(...fundArgs, ...gasArgs(o)),
    FALLBACK_GAS.createDeal,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "createAndFundDeal", fundArgs)
  );
  await fundTx.wait();
  return { ...(approveTxHash ? { approveTxHash } : {}), fundTxHash: fundTx.hash };
}

export async function approveTransfer({
  signer,
  config,
  dealIdBytes32,
  legIndex,
  transferDigest,
  contractFactory = defaultFactory,
}: Common & { dealIdBytes32: string; legIndex: number; transferDigest: string }): Promise<{ txHash: string }> {
  await preflight(signer, config, [{ address: config.vault, label: "Charta vault" }]);
  if (!isHexString(transferDigest, 32) || transferDigest === ZeroHash) {
    throw new Error("The transfer digest must be a non-zero 32-byte hex value.");
  }
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;
  const owner = await signer.getAddress();
  const approveArgs = [dealIdBytes32, legIndex, transferDigest] as const;
  const tx = await sendWithGasFallback(
    (o) => vault.approveTransfer(...approveArgs, ...gasArgs(o)),
    FALLBACK_GAS.approveTransfer,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "approveTransfer", approveArgs)
  );
  await tx.wait();
  return { txHash: tx.hash };
}

/** Originator only. Gives `holder` authority over one leg, up to `maxAmountBaseUnits`, until `expiresAt` (at most the deal expiry). */
export async function grantMandate({
  signer,
  config,
  dealIdBytes32,
  holder,
  legIndex,
  maxAmountBaseUnits,
  expiresAt,
  contractFactory = defaultFactory,
}: Common & {
  dealIdBytes32: string;
  holder: string;
  legIndex: number;
  maxAmountBaseUnits: string;
  expiresAt: number;
}): Promise<{ txHash: string }> {
  await preflight(signer, config, [{ address: config.vault, label: "Charta vault" }]);
  if (!isAddress(holder)) throw new Error("The mandate holder must be a valid address.");
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;
  const owner = await signer.getAddress();
  const grantArgs = [dealIdBytes32, holder, 1n << BigInt(legIndex), BigInt(maxAmountBaseUnits), expiresAt] as const;
  const tx = await sendWithGasFallback(
    (o) => vault.grantMandate(...grantArgs, ...gasArgs(o)),
    FALLBACK_GAS.grantMandate,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "grantMandate", grantArgs)
  );
  await tx.wait();
  return { txHash: tx.hash };
}

/** Originator only. Ends `holder`'s authority over the deal. Notes already sent stay on chain, but they cannot be claimed until the mandate is granted again. */
export async function revokeMandate({
  signer,
  config,
  dealIdBytes32,
  holder,
  contractFactory = defaultFactory,
}: Common & { dealIdBytes32: string; holder: string }): Promise<{ txHash: string }> {
  await preflight(signer, config, [{ address: config.vault, label: "Charta vault" }]);
  if (!isAddress(holder)) throw new Error("The mandate holder must be a valid address.");
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;
  const owner = await signer.getAddress();
  const revokeArgs = [dealIdBytes32, holder] as const;
  const tx = await sendWithGasFallback(
    (o) => vault.revokeMandate(...revokeArgs, ...gasArgs(o)),
    FALLBACK_GAS.revokeMandate,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "revokeMandate", revokeArgs)
  );
  await tx.wait();
  return { txHash: tx.hash };
}

export const CLAIM_TYPES = {
  ClaimToStealth: [
    { name: "dealId", type: "bytes32" },
    { name: "legIndex", type: "uint8" },
    { name: "stealthAddress", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "salt", type: "bytes32" },
    { name: "actor", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
};

export interface ClaimRequest {
  dealIdBytes32: string;
  legIndex: number;
  stealthAddress: string;
  amountBaseUnits: string;
  salt: string;
  deadline: number;
}

/** Signs the vault's EIP-712 claim. The API relays it, so the actor pays no gas. */
export async function signClaim({
  signer,
  config,
  claim,
}: {
  signer: Signer;
  config: ChainConfig;
  claim: ClaimRequest;
}): Promise<{ signature: string; actor: string }> {
  const actor = await signer.getAddress();
  const signature = await signer.signTypedData(
    { name: "ConfidentialDealVault", version: "1", chainId: config.chainId, verifyingContract: config.vault },
    CLAIM_TYPES,
    {
      dealId: claim.dealIdBytes32,
      legIndex: claim.legIndex,
      stealthAddress: claim.stealthAddress,
      amount: BigInt(claim.amountBaseUnits),
      salt: claim.salt,
      actor,
      deadline: claim.deadline,
    }
  );
  return { signature, actor };
}
