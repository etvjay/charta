import { readFileSync } from "node:fs";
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

const require = createRequire(import.meta.url);
const snarkjs = require("../api/node_modules/snarkjs/build/main.cjs");
const { buildPoseidon } = require("../api/node_modules/circomlibjs/main.js");

const TESTNET_RPC = "https://rpc4testnet.qie.digital";
const MOCK_QUSDC_ADDR = "0xc50fEcd59F93458C296103aE69c8Ef88737e2586";
const VAULT_ADDR = "0xcF3b8e9B837D4dDb49eBC0f5aFD2597f0a4f5097";

const ERC20_ABI = [
  "function mint(address to, uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
];

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds) external",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt) external",
  "function approveLeg(bytes32 dealId, uint8 legIndex) external",
  "function claimToStealthBySig(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt, address actor, uint256 deadline, bytes signature) external",
  "function claimWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount, bytes proof, bytes32[] publicInputs) external",
  "function isNullifierSpent(bytes32 nullifier) external view returns (bool)",
];

async function signApiHeaders(wallet, apiKey, method, url) {
  const timestamp = Date.now().toString();
  const nonce = hexlify(randomBytes(8));
  const msg = `QIE-DEAL-API:${method.toUpperCase()}:${url}:${timestamp}:${nonce}`;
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

async function main() {
  const provider = new JsonRpcProvider(TESTNET_RPC, 1983);
  const keystoreJson = readFileSync("/home/ubuntu/.foundry/keystores/qie-deployer", "utf8");
  const keystorePass = readFileSync("/home/ubuntu/.foundry/.qie-deployer-pass", "utf8").trim();
  const origRaw = Wallet.fromEncryptedJsonSync(keystoreJson, keystorePass).connect(provider);
  const orig = new NonceManager(origRaw);
  const supRaw = Wallet.createRandom().connect(provider);
  const sup = new NonceManager(supRaw);
  const relayerRaw = Wallet.createRandom().connect(provider);
  const relayer = new NonceManager(relayerRaw);
  const outsider = Wallet.createRandom();

  console.log(`Originator: ${origRaw.address}`);
  console.log(`Supplier (ephemeral): ${supRaw.address}`);
  console.log(`Relayer (ephemeral): ${relayerRaw.address}`);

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
    },
  });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });

  const dealIdStr = `DEAL-T1983-${Date.now()}`;
  const expiresAt = Math.floor(Date.now() / 1000) + 86400;

  // Create Deal in Business API (Leg 0: Stealth; Leg 1: ZK)
  const createRes = await fetch(`${baseUrl}/api/deals`, {
    method: "POST",
    headers: await signApiHeaders(origRaw, "orig_key", "POST", "/api/deals"),
    body: JSON.stringify({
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
    }),
  });
  const deal = await createRes.json();
  console.log(`2. API Deal Created (HTTP ${createRes.status}): ${dealIdStr}, dealRoot=${deal.dealRoot}`);

  // Prepare Leg 1 Poseidon commitment for real Groth16 ZK claim
  const poseidon = await buildPoseidon();
  const F = poseidon.F;
  const dealIdZkBig = BigInt(deal.dealIdBytes32) % 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
  const dealIdZkBytes = toBeHex(dealIdZkBig, 32);
  const zkStealthAddr = Wallet.createRandom().address;
  const zkAmount = 5_000_000_000n;
  const zkSalt = 777111222333n;
  const zkSecret = 999888777666n;
  const zkCommitmentBig = F.toObject(poseidon([dealIdZkBig, 1n, BigInt(zkStealthAddr), zkAmount, zkSalt]));
  const zkNullifierBig = F.toObject(poseidon([zkCommitmentBig, zkSecret]));
  const zkCommitmentBytes = toBeHex(zkCommitmentBig, 32);
  const zkNullifierBytes = toBeHex(zkNullifierBig, 32);

  // Fund Deal 0 (Stealth leg) + Deal 1 (ZK leg) on live Testnet 1983
  const qusdcOrig = new Contract(MOCK_QUSDC_ADDR, ERC20_ABI, orig);
  const vaultOrig = new Contract(VAULT_ADDR, VAULT_ABI, orig);
  const vaultSup = new Contract(VAULT_ADDR, VAULT_ABI, sup);
  const vaultRelayer = new Contract(VAULT_ADDR, VAULT_ABI, relayer);

  await (await qusdcOrig.mint(origRaw.address, 15_000_000_000n)).wait();
  await (await qusdcOrig.approve(VAULT_ADDR, 15_000_000_000n)).wait();

  const fundTx = await vaultOrig.createAndFundDeal(
    deal.dealIdBytes32,
    deal.dealRoot,
    10_000_000_000n,
    expiresAt,
    [deal.commitments[0]],
    [1]
  );
  const fundReceipt = await fundTx.wait();
  console.log(`3. Live Testnet Stealth Deal Funded: ${fundReceipt.hash}`);

  await (await vaultOrig.grantMandate(deal.dealIdBytes32, supRaw.address, 1n, 10_000_000_000n, expiresAt)).wait();
  await (await vaultSup.approveLeg(deal.dealIdBytes32, 0)).wait();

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

  // Live Testnet Groth16 ZK Claim
  await (
    await vaultOrig.createAndFundDeal(dealIdZkBytes, deal.dealRoot, zkAmount, expiresAt, [zkCommitmentBytes, toBeHex(1n, 32)], [1, 1])
  ).wait();
  await (await vaultOrig.grantMandate(dealIdZkBytes, supRaw.address, 2n, zkAmount, expiresAt)).wait();
  await (await vaultSup.approveLeg(dealIdZkBytes, 1)).wait();

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    {
      dealId: dealIdZkBig.toString(),
      commitment: zkCommitmentBig.toString(),
      nullifier: zkNullifierBig.toString(),
      amount: zkAmount.toString(),
      legIndex: "1",
      stealthAddress: BigInt(zkStealthAddr).toString(),
      salt: zkSalt.toString(),
      stealthSecret: zkSecret.toString(),
    },
    "/home/ubuntu/qie/circuits/build/deal_claim_js/deal_claim.wasm",
    "/home/ubuntu/qie/circuits/build/deal_claim_final.zkey"
  );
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

  const zkTx = await vaultSup.claimWithZKProof(
    dealIdZkBytes,
    1,
    zkCommitmentBytes,
    zkNullifierBytes,
    zkStealthAddr,
    zkAmount,
    encodedProof,
    publicInputs
  );
  const zkReceipt = await zkTx.wait();
  const zkBal = await qusdcOrig.balanceOf(zkStealthAddr);
  const zkSpent = await vaultOrig.isNullifierSpent(zkNullifierBytes);
  console.log(`6. Live Testnet Groth16 ZK Claim Tx: ${zkReceipt.hash}`);
  console.log(`   ZK Stealth Address (${zkStealthAddr}) mQUSDC Balance: ${zkBal}, Nullifier Spent: ${zkSpent}`);

  // Receipt check
  const recRes = await fetch(`${baseUrl}/api/deals/${dealIdStr}/receipt?legIndex=0&format=xml`, {
    headers: await signApiHeaders(supRaw, "sup_key", "GET", `/api/deals/${dealIdStr}/receipt?legIndex=0&format=xml`),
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
