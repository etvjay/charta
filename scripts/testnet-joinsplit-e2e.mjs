import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  AbiCoder,
  Contract,
  JsonRpcProvider,
  NonceManager,
  Wallet,
  keccak256,
  parseEther,
  toBeHex,
} from "../api/node_modules/ethers/lib.esm/index.js";
import { encryptNoteEnvelope, decryptNoteEnvelope } from "../api/dist/crypto/noteEncryption.js";
import { computeDealId, encodePlonkProof, randomDealSalt } from "../sdk/dist/index.js";

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const TESTNET_RPC = "https://rpc4testnet.qie.digital";
// Deployed addresses change on every redeploy. Pass the current ones; the script refuses stale defaults.
const MOCK_QUSDC_ADDR = process.env.CHARTA_QUSDC_ADDRESS;
const VAULT_ADDR = process.env.CHARTA_VAULT_ADDRESS;
if (!MOCK_QUSDC_ADDR || !VAULT_ADDR) {
  throw new Error("Set CHARTA_QUSDC_ADDRESS and CHARTA_VAULT_ADDRESS to the current Testnet 1983 deployment");
}
const CIRCUITS_BUILD = fileURLToPath(new URL("../circuits/build", import.meta.url));

const ERC20_ABI = [
  "function mint(address to, uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
];

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds) external",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt) external",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external",
  "function claimApprovalDigest(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount) external pure returns (bytes32)",
  "function joinSplitApprovalDigest(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes) external pure returns (bytes32)",
  "function getTransferApprovalCount(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external view returns (uint8)",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof) external",
  "function isNullifierSpent(bytes32 nullifier) external view returns (bool)",
  "function isCommitmentActive(bytes32 dealId, bytes32 commitment) external view returns (bool)",
  "event EncryptedNoteCreated(bytes32 indexed dealId, uint8 indexed legIndex, bytes32 indexed commitment, bytes encryptedNote)",
];

/** PLONK proof for the JoinSplit adapter: snarkjs proof, off-chain check, abi.encode(uint256[24]). */
async function provePlonk(name, input) {
  const { proof, publicSignals } = await snarkjs.plonk.fullProve(
    input,
    `${CIRCUITS_BUILD}/${name}_js/${name}.wasm`,
    `${CIRCUITS_BUILD}/${name}_plonk.zkey`
  );
  const vk = JSON.parse(readFileSync(`${CIRCUITS_BUILD}/${name}_plonk_vk.json`, "utf8"));
  if (!(await snarkjs.plonk.verify(vk, publicSignals, proof))) {
    throw new Error(`${name}: off-chain PLONK verification failed`);
  }
  const calldata = await snarkjs.plonk.exportSolidityCallData(proof, publicSignals);
  const [proofWords] = JSON.parse(`[${calldata.replace("][", "],[")}]`);
  const proofBytes = AbiCoder.defaultAbiCoder().encode(["uint256[24]"], [proofWords]);
  if (encodePlonkProof(proof, publicSignals).proof !== proofBytes) {
    throw new Error(`${name}: SDK encodePlonkProof disagrees with snarkjs calldata`);
  }
  return { proofBytes };
}

async function main() {
  const provider = new JsonRpcProvider(TESTNET_RPC, 1983);
  const keystoreJson = readFileSync(join(homedir(), ".foundry", "keystores", "qie-deployer"), "utf8");
  const keystorePass = readFileSync(join(homedir(), ".foundry", ".qie-deployer-pass"), "utf8").trim();
  const origRaw = Wallet.fromEncryptedJsonSync(keystoreJson, keystorePass).connect(provider);
  const orig = new NonceManager(origRaw);
  const supRaw = Wallet.createRandom().connect(provider);
  const sup = new NonceManager(supRaw);
  const subcontractor = Wallet.createRandom();
  const supplierChange = Wallet.createRandom();

  await (await orig.sendTransaction({ to: supRaw.address, value: parseEther("0.05") })).wait();

  const poseidon = await buildPoseidon();
  const F = poseidon.F;

  // DealId from computeDealId(originator, salt). It is already below the BN254 field.
  const dealSalt = randomDealSalt();
  const dealId = computeDealId(origRaw.address, dealSalt);
  const dealIdVal = BigInt(dealId);
  const legIndexVal = 0n;
  const inAmount = 10_000_000_000n;
  const inStealth = Wallet.createRandom().address;
  const inSalt = 111222333444n;
  const inSecret = 555666777888n;

  const inCommitmentBig = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(inStealth), inAmount, inSalt]));
  const inNullifierBig = F.toObject(poseidon([inCommitmentBig, inSecret]));

  const outAmount0 = 6_000_000_000n;
  const outSalt0 = 222333444555n;
  const outCommitment0Big = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(subcontractor.address), outAmount0, outSalt0]));

  const outAmount1 = 4_000_000_000n;
  const outSalt1 = 333444555666n;
  const outCommitment1Big = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(supplierChange.address), outAmount1, outSalt1]));

  const inCBytes = toBeHex(inCommitmentBig, 32);
  const inNBytes = toBeHex(inNullifierBig, 32);
  const outC0Bytes = toBeHex(outCommitment0Big, 32);
  const outC1Bytes = toBeHex(outCommitment1Big, 32);
  const expiresAt = Math.floor(Date.now() / 1000) + 86400;

  const qusdc = new Contract(MOCK_QUSDC_ADDR, ERC20_ABI, orig);
  const vaultOrig = new Contract(VAULT_ADDR, VAULT_ABI, orig);
  const vaultSup = new Contract(VAULT_ADDR, VAULT_ABI, sup);

  await (await qusdc.mint(origRaw.address, inAmount)).wait();
  await (await qusdc.approve(VAULT_ADDR, inAmount)).wait();
  const fundTx = await vaultOrig.createAndFundDeal(dealId, dealSalt, toBeHex(888n, 32), inAmount, expiresAt, [inCBytes], [1]);
  const fundRec = await fundTx.wait();
  console.log(`1. Funded Deal on Testnet 1983: ${fundRec.hash}`);

  await (await vaultOrig.grantMandate(dealId, supRaw.address, 1n, inAmount, expiresAt)).wait();
  // Encrypt both output notes BEFORE proving. The proof binds notesHash to these exact bytes.
  const enc0 = encryptNoteEnvelope(subcontractor.signingKey.compressedPublicKey, {
    dealId,
    legIndex: 0,
    stealthAddress: subcontractor.address,
    amountBaseUnits: outAmount0.toString(),
    salt: outSalt0.toString(),
  });
  const enc1 = encryptNoteEnvelope(supplierChange.signingKey.compressedPublicKey, {
    dealId,
    legIndex: 0,
    stealthAddress: supplierChange.address,
    amountBaseUnits: outAmount1.toString(),
    salt: outSalt1.toString(),
  });
  const notesHash = BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(["bytes", "bytes"], [enc0, enc1]))) >> 3n;

  const joinSplitDigest = await vaultSup.joinSplitApprovalDigest(
    dealId,
    0,
    inCBytes,
    inNBytes,
    [outC0Bytes, outC1Bytes],
    [enc0, enc1]
  );
  await (await vaultSup.approveTransfer(dealId, 0, joinSplitDigest)).wait();

  const { proofBytes } = await provePlonk("joinsplit", {
    dealId: dealIdVal.toString(),
    legIndex: "0",
    inCommitment: inCommitmentBig.toString(),
    inNullifier: inNullifierBig.toString(),
    outCommitment0: outCommitment0Big.toString(),
    outCommitment1: outCommitment1Big.toString(),
    notesHash: notesHash.toString(),
    inAmount: inAmount.toString(),
    inStealthAddr: BigInt(inStealth).toString(),
    inSalt: inSalt.toString(),
    inSecret: inSecret.toString(),
    outAmount0: outAmount0.toString(),
    outStealthAddr0: BigInt(subcontractor.address).toString(),
    outSalt0: outSalt0.toString(),
    outAmount1: outAmount1.toString(),
    outStealthAddr1: BigInt(supplierChange.address).toString(),
    outSalt1: outSalt1.toString(),
  });

  const jsTx = await vaultSup.transferConfidentialNoteWithZKProof(
    dealId,
    0,
    inCBytes,
    inNBytes,
    [outC0Bytes, outC1Bytes],
    [enc0, enc1],
    proofBytes
  );
  const jsRec = await jsTx.wait();
  console.log(`2. Live Testnet 1983 PLONK JoinSplit Tx: ${jsRec.hash}`);

  const transferLogs = jsRec.logs.filter(
    (l) => l.address.toLowerCase() === MOCK_QUSDC_ADDR.toLowerCase()
  );
  console.log(`3. ERC-20 Transfer logs in JoinSplit tx: ${transferLogs.length} (expected 0)`);

  const encEvents = jsRec.logs
    .map((l) => {
      try {
        return vaultOrig.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e && e.name === "EncryptedNoteCreated");

  const dec0 = decryptNoteEnvelope(subcontractor.privateKey, encEvents[0].args.encryptedNote);
  console.log(`4. Subcontractor decrypted on-chain EncryptedNoteCreated: amount=${dec0.amountBaseUnits} (6000.000000 mQUSDC)`);
  console.log(`5. Active commitments on-chain: out0=${await vaultOrig.isCommitmentActive(dealId, outC0Bytes)}, out1=${await vaultOrig.isCommitmentActive(dealId, outC1Bytes)}, nullifierSpent=${await vaultOrig.isNullifierSpent(inNBytes)}`);
  console.log("\nLIVE TESTNET 1983 PLONK JOINSPLIT + ENCRYPTED TRANSFER VERIFIED!");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
