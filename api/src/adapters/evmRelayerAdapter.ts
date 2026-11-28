import { Contract, Interface, JsonRpcProvider, Wallet, type ContractRunner } from "ethers";
import { HttpError } from "../services/dealService.js";
import {
  ChainSyncService,
  type ChainEvents,
  type ChainSource,
  type ChainStateReader,
  type IRelayerAdapter,
  type RelayClaimInput,
  type RelayJoinSplitInput,
} from "../services/chainSyncService.js";
import { RelayerGuard, relayerGuardConfigFromEnv } from "../services/relayerGuard.js";

export const VAULT_ABI = [
  "function claimToStealthBySig(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt, address actor, uint256 deadline, bytes signature) external",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof) external",
  "event DealFunded(bytes32 indexed dealId, address indexed originator, bytes32 indexed dealRoot, uint256 totalFunded, uint8 legCount, uint64 expiresAt)",
  "event TransferApproved(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed transferDigest, address signer, uint8 approvalCount, uint8 threshold)",
  "event NoteSpent(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 nullifier)",
  "event EncryptedNoteCreated(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed commitment, bytes encryptedNote)",
  "event DealRefunded(bytes32 indexed dealId, address indexed originator, uint256 amount)",
  "function getLegThreshold(bytes32 dealId, uint8 legIndex) view returns (uint8)",
  "function getTransferApprovalCount(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) view returns (uint8)",
];

const VAULT_INTERFACE = new Interface(VAULT_ABI);

export type RelayMethod = "claimToStealthBySig" | "transferConfidentialNoteWithZKProof";

export interface RelayerTxReceipt {
  hash: string;
  gasUsed: bigint;
  status: number | null;
}

export interface RelayerTx {
  hash: string;
  wait(): Promise<RelayerTxReceipt | null>;
}

/** The chain operations the relayer needs. Tests inject a fake; production uses ethers. */
export interface RelayerChain {
  readonly relayerAddress: string;
  getBalance(address: string): Promise<bigint>;
  /** Simulates the call and returns its gas estimate. Throws when the call would revert. */
  estimateGas(method: RelayMethod, args: unknown[]): Promise<bigint>;
  send(method: RelayMethod, args: unknown[]): Promise<RelayerTx>;
  /** Vault view reads used to mirror approval state. Optional: fakes that omit them make the adapter reads fail. */
  readLegThreshold?(dealIdBytes32: string, legIndex: number): Promise<number>;
  readTransferApprovalCount?(dealIdBytes32: string, legIndex: number, transferDigest: string): Promise<number>;
}

export function createEthersRelayerChain(rpcUrl: string, vaultAddress: string, relayerPrivateKey: string): RelayerChain {
  const provider = new JsonRpcProvider(rpcUrl);
  const signer = new Wallet(relayerPrivateKey, provider);
  const vault = new Contract(vaultAddress, VAULT_ABI, signer);
  return {
    relayerAddress: signer.address,
    getBalance: (address: string) => provider.getBalance(address),
    estimateGas: (method: RelayMethod, args: unknown[]) => vault.getFunction(method).estimateGas(...args),
    readLegThreshold: async (dealIdBytes32: string, legIndex: number) =>
      Number(await vault.getFunction("getLegThreshold")(dealIdBytes32, legIndex)),
    readTransferApprovalCount: async (dealIdBytes32: string, legIndex: number, transferDigest: string) =>
      Number(await vault.getFunction("getTransferApprovalCount")(dealIdBytes32, legIndex, transferDigest)),
    send: async (method: RelayMethod, args: unknown[]): Promise<RelayerTx> => {
      const tx = await vault.getFunction(method)(...args);
      return {
        hash: tx.hash,
        wait: async () => {
          const receipt = await tx.wait();
          return receipt ? { hash: receipt.hash, gasUsed: receipt.gasUsed, status: receipt.status } : null;
        },
      };
    },
  };
}

/** A real execution revert from the node. RPC, network, and timeout failures are not reverts. */
function isExecutionRevert(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (e?.code === "CALL_EXCEPTION") return true;
  return typeof e?.message === "string" && e.message.includes("execution reverted");
}

export interface EvmRelayerOptions {
  /** Injected chain (tests). Defaults to an ethers provider and wallet built from the arguments. */
  chain?: RelayerChain;
  /** Gas guard. Defaults to an in-memory guard built from the environment. */
  guard?: RelayerGuard;
}

export class EvmRelayerAdapter implements IRelayerAdapter {
  private readonly chain: RelayerChain;
  private readonly guard: RelayerGuard;

  constructor(rpcUrl: string, vaultAddress: string, relayerPrivateKey: string, options: EvmRelayerOptions = {}) {
    this.chain = options.chain ?? createEthersRelayerChain(rpcUrl, vaultAddress, relayerPrivateKey);
    this.guard = options.guard ?? new RelayerGuard(undefined, relayerGuardConfigFromEnv());
  }

  async relayClaimToStealth(input: RelayClaimInput): Promise<{ txHash: string }> {
    return this.relay("claimToStealthBySig", [
      input.dealIdBytes32,
      input.legIndex,
      input.stealthAddress,
      BigInt(input.amountBaseUnits),
      input.salt,
      input.actorAddress,
      BigInt(input.deadline),
      input.signature,
    ]);
  }

  async relayJoinSplit(input: RelayJoinSplitInput): Promise<{ txHash: string }> {
    return this.relay("transferConfidentialNoteWithZKProof", [
      input.dealIdBytes32,
      input.legIndex,
      input.inCommitment,
      input.inNullifier,
      input.outCommitments,
      input.encryptedNotes,
      input.proof,
    ]);
  }

  /** Vault threshold of one leg (read-only). Throws when the chain has no read support or the call fails. */
  async getLegThreshold(dealIdBytes32: string, legIndex: number): Promise<number> {
    if (!this.chain.readLegThreshold) throw new Error("vault state reads are not configured");
    return this.chain.readLegThreshold(dealIdBytes32, legIndex);
  }

  /** Vault count of signers that approved one transfer digest (read-only). */
  async getTransferApprovalCount(dealIdBytes32: string, legIndex: number, transferDigest: string): Promise<number> {
    if (!this.chain.readTransferApprovalCount) throw new Error("vault state reads are not configured");
    return this.chain.readTransferApprovalCount(dealIdBytes32, legIndex, transferDigest);
  }

  /**
   * Order: balance floor, simulation (a revert gives 422, other estimate failures 503), per-tx cap, budget reservation (429),
   * broadcast, receipt, settlement to actual gas. A failed broadcast releases the reservation.
   */
  private async relay(method: RelayMethod, args: unknown[]): Promise<{ txHash: string }> {
    this.guard.checkBalance(await this.chain.getBalance(this.chain.relayerAddress));

    let estimate: bigint;
    try {
      estimate = await this.chain.estimateGas(method, args);
    } catch (err) {
      // Only a real execution revert is a 422. Any other failure is a relayer outage, and its text is not echoed.
      if (isExecutionRevert(err)) throw new HttpError(422, "Transaction would revert");
      throw new HttpError(503, "Relayer unavailable");
    }
    this.guard.checkGasCap(estimate);

    const reservation = await this.guard.reserve(estimate);
    let tx: RelayerTx;
    try {
      tx = await this.chain.send(method, args);
    } catch (err) {
      await this.guard.settle(reservation, 0n);
      throw err;
    }

    let receipt: RelayerTxReceipt | null;
    try {
      receipt = await tx.wait();
    } catch (err) {
      // ethers attaches the mined receipt to CALL_EXCEPTION. Without one, the outcome is unknown and
      // the estimate stays reserved.
      const mined = (err as { receipt?: { gasUsed?: bigint } }).receipt;
      await this.guard.settle(reservation, mined?.gasUsed ?? estimate);
      throw new HttpError(502, "Relayed transaction failed on-chain or its outcome is unknown");
    }

    await this.guard.settle(reservation, receipt?.gasUsed ?? estimate);
    if (receipt && receipt.status === 0) {
      throw new HttpError(502, "Relayed transaction reverted on-chain: " + receipt.hash);
    }
    return { txHash: String(receipt?.hash ?? tx.hash) };
  }
}

/** The subset of an ethers provider that the poller uses. */
export interface PollProvider {
  getBlockNumber(): Promise<number>;
  getBlock(blockNumber: number): Promise<{ hash: string | null } | null>;
  getLogs(filter: { address: string; fromBlock: number; toBlock: number }): Promise<
    Array<{ topics: readonly string[]; data: string; transactionHash: string; blockNumber: number; index: number }>
  >;
  /** Chain id the provider is connected to. Checked against expectedChainId before each poll. */
  getNetwork?(): Promise<{ chainId: bigint | number }>;
}

export interface PollOptions {
  /** Injected provider (tests). Defaults to a JsonRpcProvider for rpcUrl. */
  provider?: PollProvider;
  /** Blocks below the head that must exist before they are read (CHAIN_CONFIRMATIONS, default 12). */
  confirmations?: number;
  /** Largest block range read in one pass (default 2000). */
  maxBlockSpan?: number;
  /** Reorg window in blocks (CHAIN_MAX_REORG_DEPTH, default 64). */
  maxReorgDepth?: number;
  /** Chain id the poll must be connected to (QIE 1983 in production). A mismatch aborts the poll with no writes. */
  expectedChainId?: number;
  /**
   * Vault reads that refresh the displayed threshold and approval counts after each poll.
   * Defaults to a read-only contract call through the same provider.
   */
  stateReader?: ChainStateReader;
}

/** Read-only vault calls through a provider. The contract is built per call, so a failure stays inside the caller's try block. */
export function createVaultStateReader(provider: PollProvider, vaultAddress: string): ChainStateReader {
  const read = (fn: "getLegThreshold" | "getTransferApprovalCount", args: unknown[]) =>
    new Contract(vaultAddress, VAULT_ABI, provider as unknown as ContractRunner).getFunction(fn)(...args);
  return {
    getLegThreshold: async (dealIdBytes32: string, legIndex: number) =>
      Number(await read("getLegThreshold", [dealIdBytes32, legIndex])),
    getTransferApprovalCount: async (dealIdBytes32: string, legIndex: number, transferDigest: string) =>
      Number(await read("getTransferApprovalCount", [dealIdBytes32, legIndex, transferDigest])),
  };
}

/**
 * Reads confirmed vault logs and applies them through ChainSyncService. Reorg handling, the
 * overlap guard, and the confirmation window live in ChainSyncService.syncFromSource.
 */
export async function pollVaultEvents(
  rpcUrl: string,
  vaultAddress: string,
  chainSyncService: ChainSyncService,
  options: PollOptions = {}
): Promise<{ fromBlock: number; toBlock: number; updatedDeals: number }> {
  const provider: PollProvider =
    options.provider ?? (new JsonRpcProvider(rpcUrl) as unknown as PollProvider);

  if (options.expectedChainId !== undefined) {
    if (!provider.getNetwork) {
      throw new Error("chain id check failed: the provider cannot report its chain id");
    }
    const actual = Number((await provider.getNetwork()).chainId);
    if (actual !== options.expectedChainId) {
      throw new Error(`chain id mismatch: expected ${options.expectedChainId} but the RPC reports ${actual}; no events applied`);
    }
  }

  const source: ChainSource = {
    stateReader: options.stateReader ?? createVaultStateReader(provider, vaultAddress),
    getBlockNumber: () => provider.getBlockNumber(),
    getBlockHash: async (blockNumber: number) => {
      const block = await provider.getBlock(blockNumber);
      return block?.hash ?? null;
    },
    getEvents: async (fromBlock: number, toBlock: number): Promise<ChainEvents> => {
      const logs = await provider.getLogs({ address: vaultAddress, fromBlock, toBlock });
      const events: ChainEvents = {
        dealFunded: [],
        transferApproved: [],
        noteSpent: [],
        encryptedNotes: [],
        dealRefunded: [],
      };
      for (const log of logs) {
        const parsed = VAULT_INTERFACE.parseLog({ topics: [...log.topics], data: log.data });
        if (!parsed) continue;
        const txHash = log.transactionHash;
        const blockNumber = Number(log.blockNumber);

        if (parsed.name === "DealFunded") {
          events.dealFunded.push({ dealIdBytes32: String(parsed.args.dealId), txHash, blockNumber });
        } else if (parsed.name === "TransferApproved") {
          events.transferApproved.push({
            dealIdBytes32: String(parsed.args.dealId),
            legIndex: Number(parsed.args.legIndex),
            transferDigest: String(parsed.args.transferDigest),
            signer: String(parsed.args.signer),
            txHash,
            logIndex: Number(log.index),
            blockNumber,
          });
        } else if (parsed.name === "NoteSpent") {
          events.noteSpent.push({
            dealIdBytes32: String(parsed.args.dealId),
            legIndex: Number(parsed.args.legIndex),
            nullifier: String(parsed.args.nullifier),
            txHash,
            blockNumber,
          });
        } else if (parsed.name === "DealRefunded") {
          events.dealRefunded.push({ dealIdBytes32: String(parsed.args.dealId), txHash, blockNumber });
        } else if (parsed.name === "EncryptedNoteCreated") {
          events.encryptedNotes.push({
            dealIdBytes32: String(parsed.args.dealId),
            legIndex: Number(parsed.args.legIndex),
            commitment: String(parsed.args.commitment),
            encryptedNote: String(parsed.args.encryptedNote),
            txHash,
            blockNumber,
          });
        }
      }
      return events;
    },
  };

  return chainSyncService.syncFromSource(source, {
    confirmations: options.confirmations ?? 12,
    maxBlockSpan: options.maxBlockSpan ?? 2000,
    maxReorgDepth: options.maxReorgDepth ?? 64,
  });
}
