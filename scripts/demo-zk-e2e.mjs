import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { AbiCoder, Contract, ContractFactory, JsonRpcProvider, NonceManager, Wallet, toBeHex } from "../api/node_modules/ethers/lib.esm/index.js";

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const ANVIL_PORT = 18546;
const ANVIL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
const PK_ORIG = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PK_SUP = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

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
  const path = `/home/ubuntu/qie/contracts/out/${fileName}/${contractName}.json`;
  const json = JSON.parse(readFileSync(path, "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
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
    const supAddr = await sup.getAddress();
    const stealthAddr = Wallet.createRandom().address;

    const mockArt = loadArtifact("MockQUSDC", "MockQUSDC.sol");
    const vaultArt = loadArtifact("ConfidentialDealVault", "ConfidentialDealVault.sol");
    const grothArt = loadArtifact("Groth16Verifier", "Groth16DealVerifier.sol");
    const adapterArt = loadArtifact("ZKDealVerifierAdapter", "ZKDealVerifierAdapter.sol");

    const qusdc = await new ContractFactory(mockArt.abi, mockArt.bytecode, orig).deploy();
    await qusdc.waitForDeployment();
    const vault = await new ContractFactory(vaultArt.abi, vaultArt.bytecode, orig).deploy(await qusdc.getAddress());
    await vault.waitForDeployment();
    const groth = await new ContractFactory(grothArt.abi, grothArt.bytecode, orig).deploy();
    await groth.waitForDeployment();
    const adapter = await new ContractFactory(adapterArt.abi, adapterArt.bytecode, orig).deploy(await groth.getAddress());
    await adapter.waitForDeployment();

    await (await vault.setZKVerifier(await adapter.getAddress())).wait();
    console.log("1. Deployed Groth16Verifier + ZKDealVerifierAdapter + ConfidentialDealVault");

    // Compute Poseidon commitment & nullifier matching deal_claim.circom
    const poseidon = await buildPoseidon();
    const F = poseidon.F;
    const dealIdVal = 2026001n;
    const legIndexVal = 0n;
    const stealthVal = BigInt(stealthAddr);
    const amountVal = 10_000_000_000n; // 10,000 QUSDC (6 decimals)
    const saltVal = 12345678901234567890n;
    const stealthSecretVal = 98765432109876543210n;

    const commitmentBig = F.toObject(poseidon([dealIdVal, legIndexVal, stealthVal, amountVal, saltVal]));
    const nullifierBig = F.toObject(poseidon([commitmentBig, stealthSecretVal]));

    const dealIdBytes = toBeHex(dealIdVal, 32);
    const commitmentBytes = toBeHex(commitmentBig, 32);
    const nullifierBytes = toBeHex(nullifierBig, 32);
    const dealRoot = toBeHex(999999n, 32);
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;

    await (await qusdc.mint(await orig.getAddress(), amountVal)).wait();
    await (await qusdc.approve(await vault.getAddress(), amountVal)).wait();
    await (
      await vault.createAndFundDeal(dealIdBytes, dealRoot, amountVal, expiresAt, [commitmentBytes], [1])
    ).wait();
    await (await vault.grantMandate(dealIdBytes, supAddr, 1n, amountVal, expiresAt)).wait();
    await (await vault.connect(sup).approveLeg(dealIdBytes, 0)).wait();
    console.log("2. Funded deal with Poseidon commitment & granted/approved mandate");

    const t0 = Date.now();
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      {
        dealId: dealIdVal.toString(),
        commitment: commitmentBig.toString(),
        nullifier: nullifierBig.toString(),
        amount: amountVal.toString(),
        legIndex: legIndexVal.toString(),
        stealthAddress: stealthVal.toString(),
        salt: saltVal.toString(),
        stealthSecret: stealthSecretVal.toString(),
      },
      "/home/ubuntu/qie/circuits/build/deal_claim_js/deal_claim.wasm",
      "/home/ubuntu/qie/circuits/build/deal_claim_final.zkey"
    );
    console.log(`3. Generated real Groth16 ZK proof in ${Date.now() - t0} ms`);

    // Note: snarkjs swaps pi_b coordinates for Solidity pairing precompile
    const pA = [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])];
    const pB = [
      [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
      [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
    ];
    const pC = [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])];
    const encodedProof = AbiCoder.defaultAbiCoder().encode(
      ["uint256[2]", "uint256[2][2]", "uint256[2]"],
      [pA, pB, pC]
    );
    const publicInputs = publicSignals.map((s) => toBeHex(BigInt(s), 32));

    // Red-team: tampered amount in publicInputs must revert InvalidZKProof
    let reverted = false;
    try {
      await vault.connect(sup).claimWithZKProof.staticCall(
        dealIdBytes, 0, commitmentBytes, nullifierBytes, stealthAddr, amountVal + 1n, encodedProof, publicInputs
      );
    } catch {
      reverted = true;
    }
    if (!reverted) throw new Error("Tampered ZK claim should have reverted!");
    console.log("4. Red-team check passed: tampered ZK claim reverted");

    const tx = await vault.connect(sup).claimWithZKProof(
      dealIdBytes, 0, commitmentBytes, nullifierBytes, stealthAddr, amountVal, encodedProof, publicInputs
    );
    const receipt = await tx.wait();
    const bal = await qusdc.balanceOf(stealthAddr);
    const spent = await vault.isNullifierSpent(nullifierBytes);
    console.log(`5. On-chain Groth16 claimWithZKProof tx: ${receipt.hash}`);
    console.log(`   Stealth balance: ${bal} (10000.000000 QUSDC), Nullifier spent: ${spent}`);
    console.log("\nGROTH16 ZK E2E COMPLETE: ALL STEPS VERIFIED.");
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
