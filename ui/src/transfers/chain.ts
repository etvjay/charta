import { Contract, isAddress, type Signer } from "ethers";
import type { ChainConfig } from "../chain/vault";
import { FALLBACK_GAS, gasArgs, officialFit, preflight, sendWithGasFallback } from "../chain/preflight";
import { computeDealId, encryptNote, noteCommitment, noteNullifier, notesHash, randomDealSalt, randomFieldElement, type Note } from "./notes";
import { creatorNoteSecrets } from "./recovery";
import { proveClaim, proveJoinSplit, type ClaimInput, type JoinSplitInput } from "./prove";

type ContractFactory = (address: string, abi: readonly string[], signer: Signer) => unknown;
const defaultFactory: ContractFactory = (a, abi, s) => new Contract(a, abi, s);
type Prover = (input: JoinSplitInput) => Promise<{ proof: string; publicInputs: string[] }>;
type ClaimProver = (input: ClaimInput) => Promise<{ proof: string; publicInputs: string[] }>;

const TOKEN_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
] as const;
const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds)",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt)",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest)",
  "function joinSplitApprovalDigest(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes) pure returns (bytes32)",
  "function claimApprovalDigest(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount) pure returns (bytes32)",
  "function claimWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount, bytes proof, bytes32[] publicInputs)",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof)",
] as const;

interface Tx {
  hash: string;
  wait(): Promise<unknown>;
}
interface TokenLike {
  approve(spender: string, amount: bigint, overrides?: { gasLimit: bigint }): Promise<Tx>;
  allowance(owner: string, spender: string): Promise<bigint>;
}
interface VaultLike {
  createAndFundDeal(...a: unknown[]): Promise<Tx>;
  grantMandate(...a: unknown[]): Promise<Tx>;
  approveTransfer(...a: unknown[]): Promise<Tx>;
  joinSplitApprovalDigest(...a: unknown[]): Promise<string>;
  transferConfidentialNoteWithZKProof(...a: unknown[]): Promise<Tx>;
  claimApprovalDigest(...a: unknown[]): Promise<string>;
  claimWithZKProof(...a: unknown[]): Promise<Tx>;
}

interface Common {
  signer: Signer;
  config: ChainConfig;
  contractFactory?: ContractFactory;
}

export type Step = "approve" | "create" | "mandate" | "encrypt" | "approve-transfer" | "prove" | "send" | "publish";

export interface CreateConfidentialDealResult {
  note: Note;
  dealId: string;
  txHashes: string[];
}

/**
 * Funds a one-note deal with a Poseidon commitment, then lets the creator move that note. The note's salt and secret
 * come from the note key and the deal ID, so the creator can rebuild the note after a reload.
 */
export async function createConfidentialDeal({
  signer,
  config,
  amountBaseUnits,
  expiresAt,
  noteKeyPrivateKey,
  onStep,
  contractFactory = defaultFactory,
}: Common & { amountBaseUnits: string; expiresAt: number; noteKeyPrivateKey: string; onStep?: (s: Step) => void }): Promise<CreateConfidentialDealResult> {
  await preflight(signer, config, [{ address: config.token, label: "QUSDC token" }, { address: config.vault, label: "Charta vault" }]);
  if (!/^[1-9]\d*$/.test(amountBaseUnits)) throw new Error("The amount must be above zero.");
  const owner = await signer.getAddress();
  const amount = BigInt(amountBaseUnits);
  const dealSalt = randomDealSalt();
  const dealId = computeDealId(owner, dealSalt);
  const note: Note = {
    dealId,
    legIndex: 0,
    stealthAddress: owner,
    amountBaseUnits,
    ...creatorNoteSecrets(noteKeyPrivateKey, dealId),
  };
  const commitment = noteCommitment(note);
  const token = contractFactory(config.token, TOKEN_ABI, signer) as TokenLike;
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;
  const txHashes: string[] = [];

  if ((await token.allowance(owner, config.vault)) < amount) {
    onStep?.("approve");
    const approveArgs = [config.vault, amount] as const;
    const tx = await sendWithGasFallback(
      (o) => token.approve(...approveArgs, ...gasArgs(o)),
      FALLBACK_GAS.approve,
      officialFit(config.chainId, owner, config.token, TOKEN_ABI, "approve", approveArgs)
    );
    await tx.wait();
    txHashes.push(tx.hash);
  }
  onStep?.("create");
  const createArgs = [dealId, dealSalt, commitment, amount, expiresAt, [commitment], [1]] as const;
  const create = await sendWithGasFallback(
    (o) => vault.createAndFundDeal(...createArgs, ...gasArgs(o)),
    FALLBACK_GAS.createDeal,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "createAndFundDeal", createArgs)
  );
  await create.wait();
  txHashes.push(create.hash);
  onStep?.("mandate");
  const grantArgs = [dealId, owner, 1n, amount, expiresAt] as const;
  const grant = await sendWithGasFallback(
    (o) => vault.grantMandate(...grantArgs, ...gasArgs(o)),
    FALLBACK_GAS.grantMandate,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "grantMandate", grantArgs)
  );
  await grant.wait();
  txHashes.push(grant.hash);
  return { note, dealId, txHashes };
}

export interface SplitResult {
  sent: Note;
  change: Note;
  txHash: string;
  approveTxHash: string;
}

/** Splits one note into a note for the recipient and a change note, with a proof made in the page. */
export async function splitNote({
  signer,
  config,
  note,
  sendAmountBaseUnits,
  recipientAddress,
  recipientNoteKey,
  ownNoteKey,
  onStep,
  prover = proveJoinSplit,
  contractFactory = defaultFactory,
}: Common & {
  note: Note;
  sendAmountBaseUnits: string;
  recipientAddress: string;
  recipientNoteKey: string;
  ownNoteKey: string;
  onStep?: (s: Step) => void;
  prover?: Prover;
}): Promise<SplitResult> {
  await preflight(signer, config, [{ address: config.vault, label: "Charta vault" }]);
  if (!isAddress(recipientAddress)) throw new Error("The recipient address is not valid.");
  if (!/^[1-9]\d*$/.test(sendAmountBaseUnits)) throw new Error("The amount to send must be above zero.");
  const total = BigInt(note.amountBaseUnits);
  const send = BigInt(sendAmountBaseUnits);
  if (send >= total) throw new Error("The amount to send must be less than the note, so a change note remains.");
  const owner = await signer.getAddress();
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;

  const inCommitment = noteCommitment(note);
  const inNullifier = noteNullifier(inCommitment, note.secret);
  const sent: Note = { dealId: note.dealId, legIndex: note.legIndex, stealthAddress: recipientAddress, amountBaseUnits: send.toString(), salt: randomFieldElement(), secret: randomFieldElement() };
  const change: Note = { dealId: note.dealId, legIndex: note.legIndex, stealthAddress: owner, amountBaseUnits: (total - send).toString(), salt: randomFieldElement(), secret: randomFieldElement() };
  const out0 = noteCommitment(sent);
  const out1 = noteCommitment(change);

  onStep?.("encrypt");
  const payload = (n: Note) => ({ dealId: n.dealId, legIndex: n.legIndex, stealthAddress: n.stealthAddress, amountBaseUnits: n.amountBaseUnits, salt: n.salt, secret: n.secret });
  const enc0 = await encryptNote(recipientNoteKey, payload(sent));
  const enc1 = await encryptNote(ownNoteKey, payload(change));

  onStep?.("approve-transfer");
  const digest = await vault.joinSplitApprovalDigest(note.dealId, note.legIndex, inCommitment, inNullifier, [out0, out1], [enc0, enc1]);
  const approveArgs = [note.dealId, note.legIndex, digest] as const;
  const approve = await sendWithGasFallback(
    (o) => vault.approveTransfer(...approveArgs, ...gasArgs(o)),
    FALLBACK_GAS.approveTransfer,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "approveTransfer", approveArgs)
  );
  await approve.wait();

  onStep?.("prove");
  const { proof } = await prover({
    dealId: BigInt(note.dealId).toString(),
    legIndex: String(note.legIndex),
    inCommitment: BigInt(inCommitment).toString(),
    inNullifier: BigInt(inNullifier).toString(),
    outCommitment0: BigInt(out0).toString(),
    outCommitment1: BigInt(out1).toString(),
    notesHash: notesHash(enc0, enc1).toString(),
    inAmount: note.amountBaseUnits,
    inStealthAddr: BigInt(note.stealthAddress).toString(),
    inSalt: note.salt,
    inSecret: note.secret,
    outAmount0: sent.amountBaseUnits,
    outStealthAddr0: BigInt(sent.stealthAddress).toString(),
    outSalt0: sent.salt,
    outAmount1: change.amountBaseUnits,
    outStealthAddr1: BigInt(change.stealthAddress).toString(),
    outSalt1: change.salt,
  });

  onStep?.("send");
  const transferArgs = [note.dealId, note.legIndex, inCommitment, inNullifier, [out0, out1], [enc0, enc1], proof] as const;
  const tx = await sendWithGasFallback(
    (o) => vault.transferConfidentialNoteWithZKProof(...transferArgs, ...gasArgs(o)),
    FALLBACK_GAS.zkTransfer,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "transferConfidentialNoteWithZKProof", transferArgs)
  );
  await tx.wait();
  return { sent, change, txHash: tx.hash, approveTxHash: approve.hash };
}

export interface WithdrawResult {
  txHash: string;
  approveTxHash: string;
}

/** Pays a note out of the vault to its own address. The amount and the address become public. */
export async function withdrawNote({
  signer,
  config,
  note,
  onStep,
  prover = proveClaim,
  contractFactory = defaultFactory,
}: Common & { note: Note; onStep?: (s: Step) => void; prover?: ClaimProver }): Promise<WithdrawResult> {
  await preflight(signer, config, [{ address: config.vault, label: "Charta vault" }]);
  const vault = contractFactory(config.vault, VAULT_ABI, signer) as VaultLike;
  const owner = await signer.getAddress();
  const commitment = noteCommitment(note);
  const nullifier = noteNullifier(commitment, note.secret);

  onStep?.("approve-transfer");
  const digest = await vault.claimApprovalDigest(note.dealId, note.legIndex, commitment, nullifier, note.stealthAddress, BigInt(note.amountBaseUnits));
  const approveArgs = [note.dealId, note.legIndex, digest] as const;
  const approve = await sendWithGasFallback(
    (o) => vault.approveTransfer(...approveArgs, ...gasArgs(o)),
    FALLBACK_GAS.approveTransfer,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "approveTransfer", approveArgs)
  );
  await approve.wait();

  onStep?.("prove");
  const { proof, publicInputs } = await prover({
    dealId: BigInt(note.dealId).toString(),
    commitment: BigInt(commitment).toString(),
    nullifier: BigInt(nullifier).toString(),
    amount: note.amountBaseUnits,
    legIndex: String(note.legIndex),
    stealthAddress: BigInt(note.stealthAddress).toString(),
    salt: note.salt,
    stealthSecret: note.secret,
  });

  onStep?.("send");
  const claimArgs = [note.dealId, note.legIndex, commitment, nullifier, note.stealthAddress, BigInt(note.amountBaseUnits), proof, publicInputs] as const;
  const tx = await sendWithGasFallback(
    (o) => vault.claimWithZKProof(...claimArgs, ...gasArgs(o)),
    FALLBACK_GAS.zkClaim,
    officialFit(config.chainId, owner, config.vault, VAULT_ABI, "claimWithZKProof", claimArgs)
  );
  await tx.wait();
  return { txHash: tx.hash, approveTxHash: approve.hash };
}

/** Mints mock QUSDC to the signer. The mock token only exists on QIE Testnet, and anyone can mint it. */
export async function mintTestQusdc({
  signer,
  config,
  amountBaseUnits,
  contractFactory = defaultFactory,
}: Common & { amountBaseUnits: string }): Promise<{ txHash: string }> {
  if (config.chainId !== 1983) throw new Error("Test QUSDC is only available on QIE Testnet.");
  await preflight(signer, config, [{ address: config.token, label: "test QUSDC token" }]);
  const token = contractFactory(config.token, ["function mint(address to, uint256 amount)"], signer) as { mint(...a: unknown[]): Promise<Tx> };
  const to = await signer.getAddress();
  const mintArgs = [to, BigInt(amountBaseUnits)] as const;
  const tx = await sendWithGasFallback(
    (o) => token.mint(...mintArgs, ...gasArgs(o)),
    FALLBACK_GAS.mint,
    officialFit(config.chainId, to, config.token, ["function mint(address to, uint256 amount)"], "mint", mintArgs)
  );
  await tx.wait();
  return { txHash: tx.hash };
}
