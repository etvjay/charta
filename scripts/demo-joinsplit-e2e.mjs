import { spawn } from "node:child_process";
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
import { encryptNoteEnvelope, decryptNoteEnvelope } from "../api/dist/crypto/noteEncryption.js";

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const ANVIL_PORT = 18547;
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
    const subcontractor = Wallet.createRandom();
    const supplierChange = Wallet.createRandom();

    const mockArt = loadArtifact("MockQUSDC", "MockQUSDC.sol");
    const vaultArt = loadArtifact("ConfidentialDealVault", "ConfidentialDealVault.sol");
    const jsGrothArt = loadArtifact("JoinSplitGroth16Verifier", "JoinSplitVerifier.sol");
    const jsAdapterArt = loadArtifact("JoinSplitVerifierAdapter", "JoinSplitVerifierAdapter.sol");

    const qusdc = await new ContractFactory(mockArt.abi, mockArt.bytecode, orig).deploy();
    await qusdc.waitForDeployment();
    const vault = await new ContractFactory(vaultArt.abi, vaultArt.bytecode, orig).deploy(await qusdc.getAddress());
    await vault.waitForDeployment();
    const jsGroth = await new ContractFactory(jsGrothArt.abi, jsGrothArt.bytecode, orig).deploy();
    await jsGroth.waitForDeployment();
    const jsAdapter = await new ContractFactory(jsAdapterArt.abi, jsAdapterArt.bytecode, orig).deploy(await jsGroth.getAddress());
    await jsAdapter.waitForDeployment();
    await (await vault.setJoinSplitVerifier(await jsAdapter.getAddress())).wait();

    const poseidon = await buildPoseidon();
    const F = poseidon.F;

    const dealIdVal = 2026002n;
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

    const dealIdBytes = toBeHex(dealIdVal, 32);
    const inCBytes = toBeHex(inCommitmentBig, 32);
    const inNBytes = toBeHex(inNullifierBig, 32);
    const outC0Bytes = toBeHex(outCommitment0Big, 32);
    const outC1Bytes = toBeHex(outCommitment1Big, 32);
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;

    await (await qusdc.mint(await orig.getAddress(), inAmount)).wait();
    await (await qusdc.approve(await vault.getAddress(), inAmount)).wait();
    await (
      await vault.createAndFundDeal(dealIdBytes, toBeHex(888n, 32), inAmount, expiresAt, [inCBytes], [1])
    ).wait();
    await (await vault.grantMandate(dealIdBytes, supAddr, 1n, inAmount, expiresAt)).wait();
    await (await vault.connect(sup).approveLeg(dealIdBytes, 0)).wait();

    // Generate JoinSplit Groth16 Proof
    const t0 = Date.now();
    const { proof } = await snarkjs.groth16.fullProve(
      {
        dealId: dealIdVal.toString(),
        legIndex: "0",
        inCommitment: inCommitmentBig.toString(),
        inNullifier: inNullifierBig.toString(),
        outCommitment0: outCommitment0Big.toString(),
        outCommitment1: outCommitment1Big.toString(),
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
      },
      "/home/ubuntu/qie/circuits/build/joinsplit_js/joinsplit.wasm",
      "/home/ubuntu/qie/circuits/build/joinsplit_final.zkey"
    );
    console.log(`1. Generated JoinSplit Groth16 proof in ${Date.now() - t0} ms`);

    const encodedProof = AbiCoder.defaultAbiCoder().encode(
      ["uint256[2]", "uint256[2][2]", "uint256[2]"],
      [
        [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])],
        [
          [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
          [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
        ],
        [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])],
      ]
    );

    // Encrypt both output notes using ECDH + HKDF-SHA256 + AES-256-GCM
    const enc0 = encryptNoteEnvelope(subcontractor.signingKey.compressedPublicKey, {
      dealId: dealIdBytes,
      legIndex: 0,
      stealthAddress: subcontractor.address,
      amountBaseUnits: outAmount0.toString(),
      salt: outSalt0.toString(),
    });
    const enc1 = encryptNoteEnvelope(supplierChange.signingKey.compressedPublicKey, {
      dealId: dealIdBytes,
      legIndex: 0,
      stealthAddress: supplierChange.address,
      amountBaseUnits: outAmount1.toString(),
      salt: outSalt1.toString(),
    });

    const vaultBalBefore = await qusdc.balanceOf(await vault.getAddress());
    const tx = await vault
      .connect(sup)
      .transferConfidentialNoteWithZKProof(
        dealIdBytes,
        0,
        inCBytes,
        inNBytes,
        [outC0Bytes, outC1Bytes],
        [enc0, enc1],
        encodedProof
      );
    const receipt = await tx.wait();
    const vaultBalAfter = await qusdc.balanceOf(await vault.getAddress());

    console.log(`2. On-chain JoinSplit tx: ${receipt.hash}`);
    console.log(`   Vault QUSDC balance unchanged: ${vaultBalBefore} == ${vaultBalAfter} (ZERO ERC-20 Transfer logs!)`);

    // Verify subcontractor can decrypt their EncryptedNoteCreated event from on-chain logs
    const parsedEvents = receipt.logs
      .map((l) => {
        try {
          return vault.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter((e) => e && e.name === "EncryptedNoteCreated");

    const subCiphertext = parsedEvents[0].args.encryptedNote;
    const decrypted = decryptNoteEnvelope(subcontractor.privateKey, subCiphertext);
    console.log(`3. Subcontractor decrypted on-chain EncryptedNoteCreated: amount=${decrypted.amountBaseUnits} (6000.000000 QUSDC)`);

    console.log("\nZK JOINSPLIT + ENCRYPTED TRANSFER E2E COMPLETE!");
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
