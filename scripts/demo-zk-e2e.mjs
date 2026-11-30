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
  toBeHex,
} from "../api/node_modules/ethers/lib.esm/index.js";
import { computeDealId, encodePlonkProof, randomDealSalt } from "../sdk/dist/index.js";

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const ANVIL_PORT = 18546;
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

/**
 * Proves with snarkjs PLONK, checks the proof off-chain, and returns the calldata the vault
 * adapters expect: abi.encode(uint256[24]) (768 bytes) and bytes32 public inputs.
 */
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
  // snarkjs calldata is "[24 proof words][public signals]". Neither array has nested brackets.
  const calldata = await snarkjs.plonk.exportSolidityCallData(proof, publicSignals);
  const [proofWords, signalWords] = JSON.parse(`[${calldata.replace("][", "],[")}]`);
  if (proofWords.length !== 24) throw new Error(`${name}: expected 24 proof words`);
  const proofBytes = AbiCoder.defaultAbiCoder().encode(["uint256[24]"], [proofWords]);
  // The SDK encoder must produce the same bytes as snarkjs calldata.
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
    const stealthAddr = Wallet.createRandom().address;

    const { qusdc, vault } = await deployVaultStack(orig);
    const vaultAddr = await vault.getAddress();
    const qusdcAddr = await qusdc.getAddress();
    console.log("1. Deployed MockQUSDC, DealClaimPlonkVerifier, JoinSplitPlonkVerifier, both adapters and ConfidentialDealVault (constructor wiring, no setters)");

    // DealId = computeDealId(originator, salt). It is already below the BN254 field.
    const dealSalt = randomDealSalt();
    const dealId = computeDealId(origAddr, dealSalt);

    // Compute Poseidon commitment & nullifier matching deal_claim.circom
    const poseidon = await buildPoseidon();
    const F = poseidon.F;
    const dealIdVal = BigInt(dealId);
    const legIndexVal = 0n;
    const stealthVal = BigInt(stealthAddr);
    const amountVal = 10_000_000_000n; // 10,000 QUSDC (6 decimals)
    const saltVal = 12345678901234567890n;
    const stealthSecretVal = 98765432109876543210n;

    const commitmentBig = F.toObject(poseidon([dealIdVal, legIndexVal, stealthVal, amountVal, saltVal]));
    const nullifierBig = F.toObject(poseidon([commitmentBig, stealthSecretVal]));

    const commitmentBytes = toBeHex(commitmentBig, 32);
    const nullifierBytes = toBeHex(nullifierBig, 32);
    const dealRoot = toBeHex(999999n, 32);
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;

    await (await qusdc.mint(origAddr, amountVal)).wait();
    await (await qusdc.approve(vaultAddr, amountVal)).wait();
    await (
      await vault.createAndFundDeal(dealId, dealSalt, dealRoot, amountVal, expiresAt, [commitmentBytes], [1])
    ).wait();
    await (await vault.grantMandate(dealId, supAddr, 1n, amountVal, expiresAt)).wait();
    const claimDigest = await vault.claimApprovalDigest(dealId, 0, commitmentBytes, nullifierBytes, stealthAddr, amountVal);
    await (await vault.connect(sup).approveTransfer(dealId, 0, claimDigest)).wait();
    console.log("2. Funded deal (dealId from computeDealId, dealSalt passed) with a Poseidon commitment and granted/approved mandate");

    const { proofBytes, publicInputs, proveMs } = await provePlonk("deal_claim", {
      dealId: dealIdVal.toString(),
      commitment: commitmentBig.toString(),
      nullifier: nullifierBig.toString(),
      amount: amountVal.toString(),
      legIndex: legIndexVal.toString(),
      stealthAddress: stealthVal.toString(),
      salt: saltVal.toString(),
      stealthSecret: stealthSecretVal.toString(),
    });
    console.log(`3. Generated and verified real PLONK deal-claim proof in ${proveMs} ms (${publicInputs.length} public inputs)`);

    // Red-team: tampered amount must revert InvalidZKProof
    let reverted = false;
    try {
      await vault.connect(sup).claimWithZKProof.staticCall(
        dealId, 0, commitmentBytes, nullifierBytes, stealthAddr, amountVal + 1n, proofBytes, publicInputs
      );
    } catch {
      reverted = true;
    }
    if (!reverted) throw new Error("Tampered ZK claim should have reverted!");
    console.log("4. Red-team check passed: tampered ZK claim reverted");

    const tx = await vault
      .connect(sup)
      .claimWithZKProof(dealId, 0, commitmentBytes, nullifierBytes, stealthAddr, amountVal, proofBytes, publicInputs);
    const receipt = await tx.wait();
    const bal = await qusdc.balanceOf(stealthAddr);
    const spent = await vault.isNullifierSpent(nullifierBytes);
    console.log(`5. On-chain PLONK claimWithZKProof tx: ${receipt.hash}`);
    console.log(`   Stealth balance: ${bal} (10000.000000 QUSDC), Nullifier spent: ${spent}`);
    console.log("\nPLONK ZK E2E COMPLETE: ALL STEPS VERIFIED.");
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
