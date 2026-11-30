import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  AbiCoder,
  Contract,
  JsonRpcProvider,
  NonceManager,
  Wallet,
  parseEther,
  randomBytes,
  hexlify,
  toBeHex,
} from "../api/node_modules/ethers/lib.esm/index.js";
import { buildApp } from "../api/dist/app.js";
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
  "function claimToStealthBySig(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt, address actor, uint256 deadline, bytes signature) external",
  "function claimWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount, bytes proof, bytes32[] publicInputs) external",
  "function isNullifierSpent(bytes32 nullifier) external view returns (bool)",
];

/** SPEC B signing: the body hash covers the exact bytes sent ("" for no body). */
async function signApiHeaders(wallet, apiKey, method, url, bodyText = "") {
  const timestamp = Date.now().toString();
  const nonce = hexlify(randomBytes(8));
  const bodySha256 = createHash("sha256").update(bodyText, "utf8").digest("hex");
  const msg = `QIE-DEAL-API:${method.toUpperCase()}:${url}:${timestamp}:${nonce}:${bodySha256}`;
  const signature = await wallet.signMessage(msg);
  return {
    "x-api-key": apiKey,
    "x-wallet-address": wallet.address,
    "x-wallet-signature": signature,
    "x-auth-timestamp": timestamp,
    "x-auth-nonce": nonce,
    "content-type": "application/json",
  };
}

/** PLONK proof for the vault: snarkjs proof, off-chain check, abi.encode(uint256[24]) calldata. */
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
  return { proofBytes, publicInputs: publicSignals.map((s) => toBeHex(BigInt(s), 32)) };
}

async function main() {
  const provider = new JsonRpcProvider(TESTNET_RPC, 1983);
  const keystoreJson = readFileSync(join(homedir(), ".foundry", "keystores", "qie-deployer"), "utf8");
  const keystorePass = readFileSync(join(homedir(), ".foundry", ".qie-deployer-pass"), "utf8").trim();
  const origRaw = Wallet.fromEncryptedJsonSync(keystoreJson, keystorePass).connect(provider);
  const orig = new NonceManager(origRaw);
  const supRaw = Wallet.createRandom().connect(provider);
  const sup = new NonceManager(supRaw);
  const relayerRaw = Wallet.createRandom().connect(provider);
  const relayer = new NonceManager(relayerRaw);
  const outsider = Wallet.createRandom();
  // Operator verifier for QIE IDs. Its key is separate from every business (RT-B-001).
  const verifier = Wallet.createRandom();

  console.log(`Originator: ${origRaw.address}`);
  console.log(`Supplier (ephemeral): ${supRaw.address}`);
  console.log(`Relayer (ephemeral): ${relayerRaw.address}`);
  console.log(`QIE verifier (ephemeral): ${verifier.address}`);

  // Fund ephemeral supplier & relayer with 0.05 test QIE each for gas
  await (await orig.sendTransaction({ to: supRaw.address, value: parseEther("0.05") })).wait();
  await (await orig.sendTransaction({ to: relayerRaw.address, value: parseEther("0.05") })).wait();
  console.log("1. Funded ephemeral supplier & relayer with 0.05 test QIE");

  const app = await buildApp({
    dbPath: ":memory:",
    apiKeys: {
      orig_key: { actorAddress: origRaw.address, qieId: "buyer.qie" },
      sup_key: { actorAddress: supRaw.address, qieId: "supplier.qie" },
      out_key: { actorAddress: outsider.address, qieId: "outsider.qie" },
      ver_key: { actorAddress: verifier.address, qieId: "verifier.qie" },
    },
    verifierAddresses: [verifier.address],
  });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });

  // Payouts go only to operator-verified QIE IDs. The supplier establishes its ID; the verifier key verifies it.
  const establishBody = JSON.stringify({
    qieId: "supplier.qie",
    legalName: "Supplier Testnet Ltd",
    jurisdiction: "SG",
    spendingPubKey: supRaw.signingKey.compressedPublicKey,
  });
  const establishRes = await fetch(`${baseUrl}/api/orgs/establish`, {
    method: "POST",
    headers: await signApiHeaders(supRaw, "sup_key", "POST", "/api/orgs/establish", establishBody),
    body: establishBody,
  });
  if (establishRes.status !== 201) throw new Error(`establish supplier.qie failed: HTTP ${establishRes.status}`);
  const verifyHeaders = await signApiHeaders(verifier, "ver_key", "POST", "/api/qie-id/supplier.qie/verify");
  delete verifyHeaders["content-type"]; // no body, so no JSON content type (the SDK does the same)
  const verifyRes = await fetch(`${baseUrl}/api/qie-id/supplier.qie/verify`, { method: "POST", headers: verifyHeaders });
  if (verifyRes.status !== 200) throw new Error(`verify supplier.qie failed: HTTP ${verifyRes.status}`);
  console.log("1b. Established supplier.qie and operator-verified it with the verifier key");

  const dealIdStr = `DEAL-T1983-${Date.now()}`;
  const expiresAt = Math.floor(Date.now() / 1000) + 86400;

  // Create Deal in Business API (Leg 0: Stealth; Leg 1: ZK). The server returns dealIdBytes32 and dealSalt.
  const createBody = JSON.stringify({
    dealId: dealIdStr,
    expiresAt,
    legs: [
      {
        legIndex: 0,
        title: "Testnet Stealth Supply Leg",
        actorAddress: supRaw.address,
        actorQieId: "supplier.qie",
        actorSpendingPubKey: supRaw.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "10000000000",
        approvalThreshold: 1,
        approverAddresses: [supRaw.address],
        terms: { netPayout: "10000.00 QUSDC", internalMargin: "18.5%" },
        redactedFieldsForActor: ["internalMargin"],
        redactedFieldsForObserver: ["internalMargin"],
      },
      {
        legIndex: 1,
        title: "Testnet ZK Freight Leg",
        actorAddress: supRaw.address,
        actorQieId: "supplier.qie",
        actorSpendingPubKey: supRaw.signingKey.compressedPublicKey,
        observerAddresses: [],
        amountBaseUnits: "5000000000",
        approvalThreshold: 1,
        approverAddresses: [supRaw.address],
        terms: { netPayout: "5000.00 QUSDC", internalMargin: "10.0%" },
        redactedFieldsForActor: ["internalMargin"],
        redactedFieldsForObserver: ["internalMargin"],
      },
    ],
  });
  const createRes = await fetch(`${baseUrl}/api/deals`, {
    method: "POST",
    headers: await signApiHeaders(origRaw, "orig_key", "POST", "/api/deals", createBody),
    body: createBody,
  });
  const deal = await createRes.json();
  console.log(`2. API Deal Created (HTTP ${createRes.status}): ${dealIdStr}, dealRoot=${deal.dealRoot}, dealSalt=${deal.dealSalt}`);

  const qusdcOrig = new Contract(MOCK_QUSDC_ADDR, ERC20_ABI, orig);
  const vaultOrig = new Contract(VAULT_ADDR, VAULT_ABI, orig);
  const vaultSup = new Contract(VAULT_ADDR, VAULT_ABI, sup);
  const vaultRelayer = new Contract(VAULT_ADDR, VAULT_ABI, relayer);

  // Fund Deal 0 (Stealth leg) on live Testnet 1983 with the API-issued dealIdBytes32 and dealSalt
  await (await qusdcOrig.mint(origRaw.address, 15_000_000_000n)).wait();
  await (await qusdcOrig.approve(VAULT_ADDR, 15_000_000_000n)).wait();

  const fundTx = await vaultOrig.createAndFundDeal(
    deal.dealIdBytes32,
    deal.dealSalt,
    deal.dealRoot,
    10_000_000_000n,
    expiresAt,
    [deal.commitments[0]],
    [1]
  );
  const fundReceipt = await fundTx.wait();
  console.log(`3. Live Testnet Stealth Deal Funded: ${fundReceipt.hash}`);

  await (await vaultOrig.grantMandate(deal.dealIdBytes32, supRaw.address, 1n, 10_000_000_000n, expiresAt)).wait();
  // Check scoped view + 403
  const outRes = await fetch(`${baseUrl}/api/deals/${dealIdStr}/view`, {
    headers: await signApiHeaders(outsider, "out_key", "GET", `/api/deals/${dealIdStr}/view`),
  });
  console.log(`4. Outsider GET /view -> HTTP ${outRes.status}`);

  const supRes = await fetch(`${baseUrl}/api/deals/${dealIdStr}/view`, {
    headers: await signApiHeaders(supRaw, "sup_key", "GET", `/api/deals/${dealIdStr}/view`),
  });
  const supView = await supRes.json();
  const env0 = supView.legs[0].stealthEnvelope;
  const claimDigest0 = await vaultSup.claimApprovalDigest(
    deal.dealIdBytes32,
    0,
    env0.commitment,
    env0.nullifier,
    env0.stealthAddress,
    10_000_000_000n
  );
  await (await vaultSup.approveTransfer(deal.dealIdBytes32, 0, claimDigest0)).wait();

  // Relayed EIP-712 Stealth Claim on live Testnet 1983
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const sig = await supRaw.signTypedData(
    { name: "ConfidentialDealVault", version: "1", chainId: 1983, verifyingContract: VAULT_ADDR },
    {
      ClaimToStealth: [
        { name: "dealId", type: "bytes32" },
        { name: "legIndex", type: "uint8" },
        { name: "stealthAddress", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "salt", type: "bytes32" },
        { name: "actor", type: "address" },
        { name: "deadline", type: "uint256" },
      ],
    },
    {
      dealId: deal.dealIdBytes32,
      legIndex: 0,
      stealthAddress: env0.stealthAddress,
      amount: 10_000_000_000n,
      salt: env0.salt,
      actor: supRaw.address,
      deadline,
    }
  );
  const stealthTx = await vaultRelayer.claimToStealthBySig(
    deal.dealIdBytes32,
    0,
    env0.stealthAddress,
    10_000_000_000n,
    env0.salt,
    supRaw.address,
    deadline,
    sig
  );
  const stealthReceipt = await stealthTx.wait();
  const stealthBal = await qusdcOrig.balanceOf(env0.stealthAddress);
  console.log(`5. Live Testnet Relayed Stealth Claim Tx: ${stealthReceipt.hash}`);
  console.log(`   Stealth Address (${env0.stealthAddress}) mQUSDC Balance: ${stealthBal}`);

  // Live Testnet PLONK ZK Claim on a second, on-chain-only deal. Its dealId comes from computeDealId.
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const zkDealSalt = randomDealSalt();
  const zkDealId = computeDealId(origRaw.address, zkDealSalt);
  const zkDealIdBig = BigInt(zkDealId);
  const zkStealthAddr = Wallet.createRandom().address;
  const zkAmount = 5_000_000_000n;
  const zkSalt = 777111222333n;
  const zkSecret = 999888777666n;
  const zkCommitmentBig = F.toObject(poseidon([zkDealIdBig, 1n, BigInt(zkStealthAddr), zkAmount, zkSalt]));
  const zkNullifierBig = F.toObject(poseidon([zkCommitmentBig, zkSecret]));
  const zkCommitmentBytes = toBeHex(zkCommitmentBig, 32);
  const zkNullifierBytes = toBeHex(zkNullifierBig, 32);

  await (
    // The vault registers commitments by index. The ZK claim below is for leg 1, so its commitment goes at index 1.
    await vaultOrig.createAndFundDeal(zkDealId, zkDealSalt, deal.dealRoot, zkAmount, expiresAt, [toBeHex(1n, 32), zkCommitmentBytes], [1, 1])
  ).wait();
  await (await vaultOrig.grantMandate(zkDealId, supRaw.address, 2n, zkAmount, expiresAt)).wait();
  const zkClaimDigest = await vaultSup.claimApprovalDigest(zkDealId, 1, zkCommitmentBytes, zkNullifierBytes, zkStealthAddr, zkAmount);
  await (await vaultSup.approveTransfer(zkDealId, 1, zkClaimDigest)).wait();

  const { proofBytes, publicInputs } = await provePlonk("deal_claim", {
    dealId: zkDealIdBig.toString(),
    commitment: zkCommitmentBig.toString(),
    nullifier: zkNullifierBig.toString(),
    amount: zkAmount.toString(),
    legIndex: "1",
    stealthAddress: BigInt(zkStealthAddr).toString(),
    salt: zkSalt.toString(),
    stealthSecret: zkSecret.toString(),
  });

  const zkTx = await vaultSup.claimWithZKProof(
    zkDealId,
    1,
    zkCommitmentBytes,
    zkNullifierBytes,
    zkStealthAddr,
    zkAmount,
    proofBytes,
    publicInputs
  );
  const zkReceipt = await zkTx.wait();
  const zkBal = await qusdcOrig.balanceOf(zkStealthAddr);
  const zkSpent = await vaultOrig.isNullifierSpent(zkNullifierBytes);
  console.log(`6. Live Testnet PLONK ZK Claim Tx: ${zkReceipt.hash}`);
  console.log(`   ZK Stealth Address (${zkStealthAddr}) mQUSDC Balance: ${zkBal}, Nullifier Spent: ${zkSpent}`);

  // Receipt check
  const recUrl = `/api/deals/${dealIdStr}/receipt?legIndex=0&format=xml`;
  const recRes = await fetch(`${baseUrl}${recUrl}`, {
    headers: await signApiHeaders(supRaw, "sup_key", "GET", recUrl),
  });
  console.log(`7. Scoped ISO 20022 XML Receipt HTTP ${recRes.status}`);

  await app.close();
  console.log("\nLIVE QIE TESTNET (1983) E2E COMPLETE!");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
