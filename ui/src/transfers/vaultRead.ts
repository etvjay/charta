import { Interface, id, type Log } from "ethers";

/** Reads and events of the vault that the transfers page uses. Signatures copied from IConfidentialDealVault. */
export const VAULT_READ_ABI = [
  "function getDeal(bytes32 dealId) view returns (address originator, bytes32 dealRoot, uint256 totalFunded, uint256 remainingBalance, uint64 expiresAt, uint8 legCount, bool cancelled)",
  "function getMandate(bytes32 dealId, address actor) view returns (uint256 legMask, uint256 maxAmount, uint256 spentAmount, uint64 expiresAt, bool revoked)",
  "function isCommitmentActive(bytes32 dealId, bytes32 commitment) view returns (bool)",
  "function isNullifierSpent(bytes32 nullifier) view returns (bool)",
  "event DealFunded(bytes32 indexed dealId, address indexed originator, bytes32 indexed dealRoot, uint256 totalFunded, uint8 legCount, uint64 expiresAt)",
  "event MandateGranted(bytes32 indexed dealId, address indexed actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt)",
  "event EncryptedNoteCreated(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed commitment, bytes encryptedNote)",
];

/** Topic 0 of each event the scan reads. */
export const TOPIC = {
  DealFunded: id("DealFunded(bytes32,address,bytes32,uint256,uint8,uint64)"),
  MandateGranted: id("MandateGranted(bytes32,address,uint256,uint256,uint64)"),
  EncryptedNoteCreated: id("EncryptedNoteCreated(bytes32,uint8,bytes32,bytes)"),
};

interface Where {
  blockNumber: number;
  txHash: string;
}

export interface DecodedNote extends Where {
  dealId: string;
  legIndex: number;
  commitment: string;
  encryptedNote: string;
}

export interface DecodedFunded extends Where {
  dealId: string;
  originator: string;
  dealRoot: string;
  totalFunded: string;
  legCount: number;
  expiresAt: number;
}

export interface DecodedGrant extends Where {
  dealId: string;
  actor: string;
  legMask: string;
  maxAmount: string;
  expiresAt: number;
}

const iface = new Interface(VAULT_READ_ABI);

/** Decodes the vault events that the scan returns. Other logs are skipped. Amounts stay decimal strings. */
export function decodeVaultLogs(logs: Log[]): { notes: DecodedNote[]; funded: DecodedFunded[]; grants: DecodedGrant[] } {
  const notes: DecodedNote[] = [];
  const funded: DecodedFunded[] = [];
  const grants: DecodedGrant[] = [];
  for (const log of logs) {
    const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
    if (!parsed) continue;
    const where = { blockNumber: log.blockNumber, txHash: log.transactionHash };
    const args = parsed.args;
    if (parsed.name === "EncryptedNoteCreated") {
      notes.push({ dealId: args.dealId, legIndex: Number(args.legIndex), commitment: args.commitment, encryptedNote: args.encryptedNote, ...where });
    } else if (parsed.name === "DealFunded") {
      funded.push({
        dealId: args.dealId,
        originator: args.originator,
        dealRoot: args.dealRoot,
        totalFunded: args.totalFunded.toString(),
        legCount: Number(args.legCount),
        expiresAt: Number(args.expiresAt),
        ...where,
      });
    } else if (parsed.name === "MandateGranted") {
      grants.push({
        dealId: args.dealId,
        actor: args.actor,
        legMask: args.legMask.toString(),
        maxAmount: args.maxAmount.toString(),
        expiresAt: Number(args.expiresAt),
        ...where,
      });
    }
  }
  return { notes, funded, grants };
}
