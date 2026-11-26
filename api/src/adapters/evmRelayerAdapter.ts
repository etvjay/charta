import { Contract, JsonRpcProvider, Wallet } from "ethers";
import type {
  ChainEventBatch,
  ChainSyncService,
  IRelayerAdapter,
  RelayClaimInput,
  RelayJoinSplitInput,
} from "../services/chainSyncService.js";

const VAULT_ABI = [
  "function claimToStealthBySig(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt, address actor, uint256 deadline, bytes signature) external",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof) external",
  "event DealFunded(bytes32 indexed dealId, address indexed originator, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt)",
  "event LegApproved(bytes32 indexed dealId, uint8 indexed legIndex, address indexed approver, uint8 approvalCount)",
  "event NoteSpent(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed nullifier)",
  "event DealRefunded(bytes32 indexed dealId, address indexed originator, uint256 refundedAmount)",
  "event ConfidentialNoteTransferred(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes)",
];

export class EvmRelayerAdapter implements IRelayerAdapter {
  private readonly vault: Contract;

  constructor(rpcUrl: string, vaultAddress: string, relayerPrivateKey: string) {
    const provider = new JsonRpcProvider(rpcUrl);
    const signer = new Wallet(relayerPrivateKey, provider);
    this.vault = new Contract(vaultAddress, VAULT_ABI, signer);
  }

  async relayClaimToStealth(input: RelayClaimInput): Promise<{ txHash: string }> {
    const tx = await this.vault.claimToStealthBySig(
      input.dealIdBytes32,
      input.legIndex,
      input.stealthAddress,
      BigInt(input.amountBaseUnits),
      input.salt,
      input.actorAddress,
      BigInt(input.deadline),
      input.signature
    );
    const receipt = await tx.wait();
    return { txHash: String(receipt?.hash ?? tx.hash) };
  }

  async relayJoinSplit(input: RelayJoinSplitInput): Promise<{ txHash: string }> {
    const tx = await this.vault.transferConfidentialNoteWithZKProof(
      input.dealIdBytes32,
      input.legIndex,
      input.inCommitment,
      input.inNullifier,
      input.outCommitments,
      input.encryptedNotes,
      input.proof
    );
    const receipt = await tx.wait();
    return { txHash: String(receipt?.hash ?? tx.hash) };
  }
}

export async function pollVaultEvents(
  rpcUrl: string,
  vaultAddress: string,
  chainSyncService: ChainSyncService,
  maxBlockSpan = 2000
): Promise<{ fromBlock: number; toBlock: number; updatedDeals: number }> {
  const provider = new JsonRpcProvider(rpcUrl);
  const vault = new Contract(vaultAddress, VAULT_ABI, provider);
  const latestBlock = await provider.getBlockNumber();
  const lastSynced = chainSyncService.getLastSyncedBlock();
  const fromBlock = lastSynced > 0 ? lastSynced + 1 : Math.max(0, latestBlock - maxBlockSpan);

  if (fromBlock > latestBlock) {
    return { fromBlock, toBlock: latestBlock, updatedDeals: 0 };
  }

  const toBlock = Math.min(latestBlock, fromBlock + maxBlockSpan);
  const logs = await provider.getLogs({
    address: vaultAddress,
    fromBlock,
    toBlock,
  });

  const batch: ChainEventBatch = {
    toBlock,
    dealFunded: [],
    legApproved: [],
    noteSpent: [],
    encryptedNotes: [],
    dealRefunded: [],
  };

  for (const log of logs) {
    const parsed = vault.interface.parseLog({ topics: [...log.topics], data: log.data });
    if (!parsed) continue;
    const txHash = log.transactionHash;

    if (parsed.name === "DealFunded") {
      batch.dealFunded.push({ dealIdBytes32: String(parsed.args.dealId), txHash });
    } else if (parsed.name === "LegApproved") {
      batch.legApproved.push({
        dealIdBytes32: String(parsed.args.dealId),
        legIndex: Number(parsed.args.legIndex),
        signer: String(parsed.args.approver),
      });
    } else if (parsed.name === "NoteSpent") {
      batch.noteSpent.push({
        dealIdBytes32: String(parsed.args.dealId),
        legIndex: Number(parsed.args.legIndex),
        nullifier: String(parsed.args.nullifier),
        txHash,
      });
    } else if (parsed.name === "DealRefunded") {
      batch.dealRefunded.push({ dealIdBytes32: String(parsed.args.dealId), txHash });
    } else if (parsed.name === "ConfidentialNoteTransferred") {
      const dealIdBytes32 = String(parsed.args.dealId);
      const legIndex = Number(parsed.args.legIndex);
      const outCommitments = parsed.args.outCommitments as [string, string];
      const encryptedNotes = parsed.args.encryptedNotes as [string, string];
      for (let i = 0; i < 2; i++) {
        batch.encryptedNotes.push({
          dealIdBytes32,
          legIndex,
          commitment: String(outCommitments[i]),
          encryptedNote: String(encryptedNotes[i]),
          txHash,
        });
      }
    }
  }

  const { updatedDeals } = await chainSyncService.applyEventBatch(batch);
  return { fromBlock, toBlock, updatedDeals };
}
