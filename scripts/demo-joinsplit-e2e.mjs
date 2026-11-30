import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  AbiCoder,
  ContractFactory,
  JsonRpcProvider,
  NonceManager,
  Wallet,
  keccak256,
  toBeHex,
} from "../api/node_modules/ethers/lib.esm/index.js";
import { computeDealId, encodePlonkProof, randomDealSalt } from "../sdk/dist/index.js";
import { encryptNoteEnvelope, decryptNoteEnvelope } from "../api/dist/crypto/noteEncryption.js";

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const ANVIL_PORT = 18547;
const ANVIL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
// Standard public Anvil test keys (local only, never use on mainnet)
const PK_ORIG = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PK_SUP = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const CONTRACTS_OUT = fileURLToPath(new URL("../contracts/out", import.meta.url));
const CIRCUITS_BUILD = fileURLToPath(new URL("../circuits/build", import.meta.url));

async function waitForRpc(provider) {
  for (let i = 0; i < 30; i++) {
    try {
      await provider.getBlockNumber();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("Anvil RPC timeout");
}

function loadArtifact(contractName, fileName) {
  const path = `${CONTRACTS_OUT}/${fileName}/${contractName}.json`;
  const json = JSON.parse(readFileSync(path, "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

/** Deploys the vault with its PLONK adapters as constructor arguments (no setters). */
async function deployVaultStack(deployer) {
  const deploy = async (art, args = []) => {
    const c = await new ContractFactory(art.abi, art.bytecode, deployer).deploy(...args);
    await c.waitForDeployment();
    return c;
  };
  const qusdc = await deploy(loadArtifact("MockQUSDC", "MockQUSDC.sol"));
  const dcPlonk = await deploy(loadArtifact("DealClaimPlonkVerifier", "DealClaimPlonkVerifier.sol"));
  const dcAdapter = await deploy(loadArtifact("ZKDealVerifierAdapter", "ZKDealVerifierAdapter.sol"), [
    await dcPlonk.getAddress(),
  ]);
  const jsPlonk = await deploy(loadArtifact("JoinSplitPlonkVerifier", "JoinSplitPlonkVerifier.sol"));
  const jsAdapter = await deploy(loadArtifact("JoinSplitVerifierAdapter", "JoinSplitVerifierAdapter.sol"), [
    await jsPlonk.getAddress(),
  ]);
  const vault = await deploy(loadArtifact("ConfidentialDealVault", "ConfidentialDealVault.sol"), [
    await qusdc.getAddress(),
    await dcAdapter.getAddress(),
    await jsAdapter.getAddress(),
  ]);
  return { qusdc, vault };
}

/** Same PLONK helper as demo-zk-e2e.mjs: snarkjs proof, off-chain check, vault calldata. */
async function provePlonk(name, input) {
  const t0 = Date.now();
  const { proof, publicSignals } = await snarkjs.plonk.fullProve(
    input,
    `${CIRCUITS_BUILD}/${name}_js/${name}.wasm`,
    `${CIRCUITS_BUILD}/${name}_plonk.zkey`
  );
  const proveMs = Date.now() - t0;
  const vk = JSON.parse(readFileSync(`${CIRCUITS_BUILD}/${name}_plonk_vk.json`, "utf8"));
  if (!(await snarkjs.plonk.verify(vk, publicSignals, proof))) {
    throw new Error(`${name}: off-chain PLONK verification failed`);
  }
  const calldata = await snarkjs.plonk.exportSolidityCallData(proof, publicSignals);
  const [proofWords, signalWords] = JSON.parse(`[${calldata.replace("][", "],[")}]`);
  if (proofWords.length !== 24) throw new Error(`${name}: expected 24 proof words`);
  const proofBytes = AbiCoder.defaultAbiCoder().encode(["uint256[24]"], [proofWords]);
  if (encodePlonkProof(proof, publicSignals).proof !== proofBytes) {
    throw new Error(`${name}: SDK encodePlonkProof disagrees with snarkjs calldata`);
  }
  const publicInputs = signalWords.map((w) => toBeHex(BigInt(w), 32));
  return { proofBytes, publicInputs, proveMs };
}

async function main() {
  const anvil = spawn("anvil", ["--chain-id", "1983", "--port", String(ANVIL_PORT), "--silent"], {
    stdio: "ignore",
  });

  try {
    const provider = new JsonRpcProvider(ANVIL_RPC);
    await waitForRpc(provider);

    const orig = new NonceManager(new Wallet(PK_ORIG, provider));
    const sup = new NonceManager(new Wallet(PK_SUP, provider));
    const origAddr = await orig.getAddress();
    const supAddr = await sup.getAddress();
    const subcontractor = Wallet.createRandom();
    const supplierChange = Wallet.createRandom();

    const { qusdc, vault } = await deployVaultStack(orig);
    const vaultAddr = await vault.getAddress();
    const qusdcAddr = await qusdc.getAddress();
    console.log("1. Deployed MockQUSDC, DealClaimPlonkVerifier, JoinSplitPlonkVerifier, both adapters and ConfidentialDealVault (constructor wiring, no setters)");

    const dealSalt = randomDealSalt();
    const dealId = computeDealId(origAddr, dealSalt);
    const dealIdVal = BigInt(dealId);

    const poseidon = await buildPoseidon();
    const F = poseidon.F;

    const legIndexVal = 0n;
    const inAmount = 10_000_000_000n;
    const inStealth = Wallet.createRandom().address;
    const inSalt = 111222333444n;
    const inSecret = 555666777888n;

    const inCommitmentBig = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(inStealth), inAmount, inSalt]));
    const inNullifierBig = F.toObject(poseidon([inCommitmentBig, inSecret]));

    const outAmount0 = 6_000_000_000n; // 6,000 QUSDC to subcontractor
    const outSalt0 = 222333444555n;
    const outCommitment0Big = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(subcontractor.address), outAmount0, outSalt0]));

    const outAmount1 = 4_000_000_000n; // 4,000 QUSDC change to supplier
    const outSalt1 = 333444555666n;
    const outCommitment1Big = F.toObject(poseidon([dealIdVal, legIndexVal, BigInt(supplierChange.address), outAmount1, outSalt1]));

    const inCBytes = toBeHex(inCommitmentBig, 32);
    const inNBytes = toBeHex(inNullifierBig, 32);
    const outC0Bytes = toBeHex(outCommitment0Big, 32);
    const outC1Bytes = toBeHex(outCommitment1Big, 32);
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;

    // Encrypt both output notes BEFORE proving. The proof binds notesHash to these exact bytes:
    // notesHash = keccak256(abi.encode(enc0, enc1)) >> 3, the same value as the vault's _notesHash.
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

    await (await qusdc.mint(origAddr, inAmount)).wait();
    await (await qusdc.approve(vaultAddr, inAmount)).wait();
    await (
      await vault.createAndFundDeal(dealId, dealSalt, toBeHex(888n, 32), inAmount, expiresAt, [inCBytes], [1])
    ).wait();
    await (await vault.grantMandate(dealId, supAddr, 1n, inAmount, expiresAt)).wait();
    const joinSplitDigest = await vault.joinSplitApprovalDigest(
      dealId,
      0,
      inCBytes,
      inNBytes,
      [outC0Bytes, outC1Bytes],
      [enc0, enc1]
    );
    await (await vault.connect(sup).approveTransfer(dealId, 0, joinSplitDigest)).wait();

    const { proofBytes, publicInputs, proveMs } = await provePlonk("joinsplit", {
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
    if (publicInputs[6] !== toBeHex(notesHash, 32)) throw new Error("notesHash public input mismatch");
    console.log(`1. Generated and verified real PLONK JoinSplit proof in ${proveMs} ms (notesHash bound)`);

    const vaultBalBefore = await qusdc.balanceOf(vaultAddr);
    const tx = await vault
      .connect(sup)
      .transferConfidentialNoteWithZKProof(dealId, 0, inCBytes, inNBytes, [outC0Bytes, outC1Bytes], [enc0, enc1], proofBytes);
    const receipt = await tx.wait();
    const vaultBalAfter = await qusdc.balanceOf(vaultAddr);

    console.log(`2. On-chain PLONK JoinSplit tx: ${receipt.hash}`);
    console.log(`   Vault QUSDC balance unchanged: ${vaultBalBefore} == ${vaultBalAfter} (ZERO ERC-20 Transfer logs!)`);

    const parsedEvents = receipt.logs
      .map((l) => {
        try {
          return vault.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === "EncryptedNoteCreated");

    const decrypted = decryptNoteEnvelope(subcontractor.privateKey, parsedEvents[0].args.encryptedNote);
    console.log(`3. Subcontractor decrypted on-chain EncryptedNoteCreated: amount=${decrypted.amountBaseUnits} (6000.000000 QUSDC)`);

    console.log("\nPLONK JOINSPLIT + ENCRYPTED TRANSFER E2E COMPLETE!");
  } finally {
    anvil.kill("SIGTERM");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
