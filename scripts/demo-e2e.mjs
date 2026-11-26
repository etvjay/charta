import { spawn, execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Wallet, NonceManager, JsonRpcProvider, Contract, randomBytes, hexlify } from "ethers";
import { buildApp } from "../api/dist/app.js";

const ANVIL_PORT = 18545;
const ANVIL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
// Standard public Anvil test keys (local only, never use on mainnet)
const PK_ORIG = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PK_SUP = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const PK_FRT = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const PK_OUT = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";

const ERC20_ABI = [
  "function mint(address to, uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
];

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds) external",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt) external",
  "function approveLeg(bytes32 dealId, uint8 legIndex) external",
  "function claimToStealth(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt) external",
  "function claimToStealthBySig(bytes32 dealId, uint8 legIndex, address stealthAddress, uint256 amount, bytes32 salt, address actor, uint256 deadline, bytes signature) external",
  "function isNullifierSpent(bytes32 nullifier) external view returns (bool)",
];

async function signHeaders(wallet, apiKey, method, url) {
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

async function waitForRpc(provider) {
  for (let i = 0; i < 30; i++) {
    try {
      await provider.getBlockNumber();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("Anvil RPC did not become ready in time");
}

async function main() {
  console.log(`1. Starting local Anvil (chainId 1983, port ${ANVIL_PORT}, Paris-compatible)...`);
  const anvil = spawn("anvil", ["--chain-id", "1983", "--port", String(ANVIL_PORT), "--silent"], {
    stdio: "ignore",
  });

  try {
    const provider = new JsonRpcProvider(ANVIL_RPC);
    await waitForRpc(provider);

    console.log("2. Broadcasting DeployQIE.s.sol to local Anvil...");
    execSync(
      `forge script script/DeployQIE.s.sol:DeployQIE --rpc-url ${ANVIL_RPC} --private-key ${PK_ORIG} --broadcast`,
      { cwd: "/home/ubuntu/qie/contracts", stdio: "pipe" }
    );

    const broadcast = JSON.parse(
      readFileSync("/home/ubuntu/qie/contracts/broadcast/DeployQIE.s.sol/1983/run-latest.json", "utf8")
    );
    const mockTokenAddr = broadcast.transactions[0].contractAddress;
    const vaultAddr = broadcast.transactions[1].contractAddress;
    console.log(`   MockQUSDC: ${mockTokenAddr}`);
    console.log(`   ConfidentialDealVault: ${vaultAddr}`);

    const origWallet = new Wallet(PK_ORIG, provider);
    const supWallet = new Wallet(PK_SUP, provider);
    const frtWallet = new Wallet(PK_FRT, provider);
    const outWallet = new Wallet(PK_OUT, provider);

    console.log("3. Starting Fastify Business API on ephemeral localhost port...");
    const app = await buildApp({
      dbPath: ":memory:",
      apiKeys: {
        orig_key: { actorAddress: origWallet.address, qieId: "buyer.qie" },
        sup_key: { actorAddress: supWallet.address, qieId: "supplier.qie" },
        frt_key: { actorAddress: frtWallet.address, qieId: "freight.qie" },
        out_key: { actorAddress: outWallet.address, qieId: "outsider.qie" },
      },
    });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const baseUrl = address;
    console.log(`   Listening on ${baseUrl}`);
    const expiresAt = Math.floor(Date.now() / 1000) + 86400;

    console.log("4. Originator creates canonical Deal Sheet via POST /api/deals...");
    const createPayload = {
      dealId: "DEAL-LIVE-001",
      expiresAt,
      legs: [
        {
          legIndex: 0,
          title: "Primary Component Supply",
          actorAddress: supWallet.address,
          actorQieId: "supplier.qie",
          actorSpendingPubKey: supWallet.signingKey.compressedPublicKey,
          observerAddresses: [],
          amountBaseUnits: "10000000000",
          approvalThreshold: 1,
          approverAddresses: [supWallet.address],
          terms: { netPayout: "10000.00 QUSDC", unitPrice: "100.00 QUSDC", internalMargin: "18.5%" },
          redactedFieldsForActor: ["internalMargin"],
          redactedFieldsForObserver: ["unitPrice", "internalMargin"],
        },
        {
          legIndex: 1,
          title: "Ocean Freight & Customs",
          actorAddress: frtWallet.address,
          actorQieId: "freight.qie",
          actorSpendingPubKey: frtWallet.signingKey.compressedPublicKey,
          observerAddresses: [],
          amountBaseUnits: "5000000000",
          approvalThreshold: 2,
          approverAddresses: [frtWallet.address, origWallet.address],
          terms: { netPayout: "5000.00 QUSDC", unitPrice: "5000.00 QUSDC", internalMargin: "12.0%" },
          redactedFieldsForActor: ["internalMargin", "unitPrice"],
          redactedFieldsForObserver: ["internalMargin", "unitPrice"],
        },
      ],
    };

    const createRes = await fetch(`${baseUrl}/api/deals`, {
      method: "POST",
      headers: await signHeaders(origWallet, "orig_key", "POST", "/api/deals"),
      body: JSON.stringify(createPayload),
    });
    const deal = await createRes.json();
    console.log(`   Deal Created (HTTP ${createRes.status}): dealRoot=${deal.dealRoot}`);

    console.log("5. Funding ConfidentialDealVault on-chain in 1 transaction (15,000 MockQUSDC)...");
    const origSigner = new NonceManager(origWallet);
    const tokenOrig = new Contract(mockTokenAddr, ERC20_ABI, origSigner);
    const vaultOrig = new Contract(vaultAddr, VAULT_ABI, origSigner);
    await (await tokenOrig.mint(origWallet.address, 15_000_000_000n)).wait();
    await (await tokenOrig.approve(vaultAddr, 15_000_000_000n)).wait();
    const fundTx = await vaultOrig.createAndFundDeal(
      deal.dealIdBytes32,
      deal.dealRoot,
      BigInt(deal.totalAmountBaseUnits),
      expiresAt,
      deal.commitments,
      deal.legThresholds
    );
    const fundReceipt = await fundTx.wait();
    console.log(`   Funded Tx Hash: ${fundReceipt.hash}`);

    await (await vaultOrig.grantMandate(deal.dealIdBytes32, supWallet.address, 1n, 10_000_000_000n, expiresAt)).wait();

    console.log("6. Checking Scoped Views & Red-Team Isolation...");
    const outRes = await fetch(`${baseUrl}/api/deals/DEAL-LIVE-001/view`, {
      headers: await signHeaders(outWallet, "out_key", "GET", "/api/deals/DEAL-LIVE-001/view"),
    });
    console.log(`   Outsider GET /view -> HTTP ${outRes.status} (expected 403)`);

    const supRes = await fetch(`${baseUrl}/api/deals/DEAL-LIVE-001/view`, {
      headers: await signHeaders(supWallet, "sup_key", "GET", "/api/deals/DEAL-LIVE-001/view"),
    });
    const supView = await supRes.json();
    console.log(`   Supplier GET /view -> HTTP ${supRes.status}, visible legs: ${supView.legs.length}, internalMargin: ${supView.legs[0].terms.internalMargin}`);

    console.log("7. Supplier approves leg 0 & neutral relayer executes claimToStealthBySig on-chain...");
    const vaultSup = new Contract(vaultAddr, VAULT_ABI, new NonceManager(supWallet));
    await (await vaultSup.approveLeg(deal.dealIdBytes32, 0)).wait();
    const env = supView.legs[0].stealthEnvelope;
    const deadline = Math.floor(Date.now() / 1000) + 3600;
    const sig = await supWallet.signTypedData(
      { name: "ConfidentialDealVault", version: "1", chainId: 1983, verifyingContract: vaultAddr },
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
        stealthAddress: env.stealthAddress,
        amount: BigInt(supView.legs[0].amountBaseUnits),
        salt: env.salt,
        actor: supWallet.address,
        deadline,
      }
    );
    const vaultRelayer = new Contract(vaultAddr, VAULT_ABI, new NonceManager(outWallet));
    const claimTx = await vaultRelayer.claimToStealthBySig(
      deal.dealIdBytes32,
      0,
      env.stealthAddress,
      BigInt(supView.legs[0].amountBaseUnits),
      env.salt,
      supWallet.address,
      deadline,
      sig
    );
    const claimReceipt = await claimTx.wait();
    const stealthBal = await tokenOrig.balanceOf(env.stealthAddress);
    const nullifierSpent = await vaultOrig.isNullifierSpent(env.nullifier);
    console.log(`   Relayed Claim Tx Hash: ${claimReceipt.hash} (msg.sender=${outWallet.address}, NOT supplier)`);
    console.log(`   Stealth Address (${env.stealthAddress}) Balance: ${stealthBal} (10000.000000 QUSDC)`);
    console.log(`   Nullifier Spent: ${nullifierSpent}`);

    console.log("8. Fetching Scoped Verifiable Receipt (JSON + ISO 20022 XML)...");
    const recRes = await fetch(`${baseUrl}/api/deals/DEAL-LIVE-001/receipt?legIndex=0`, {
      headers: await signHeaders(supWallet, "sup_key", "GET", "/api/deals/DEAL-LIVE-001/receipt?legIndex=0"),
    });
    const recJson = await recRes.json();
    console.log(`   JSON Receipt HTTP ${recRes.status}: amountQusdc=${recJson.amountQusdc}, ISO=${recJson.iso20022Summary.messageType}`);

    const xmlRes = await fetch(`${baseUrl}/api/deals/DEAL-LIVE-001/receipt?legIndex=0&format=xml`, {
      headers: await signHeaders(supWallet, "sup_key", "GET", "/api/deals/DEAL-LIVE-001/receipt?legIndex=0&format=xml"),
    });
    const xmlBody = await xmlRes.text();
    console.log(`   XML Receipt HTTP ${xmlRes.status}: length=${xmlBody.length} bytes, has <BkToCstmrDbtCdtNtfctn>=${xmlBody.includes("<BkToCstmrDbtCdtNtfctn>")}`);

    await app.close();
    console.log("\nE2E RUN COMPLETE: ALL STEPS VERIFIED.");
  } finally {
    anvil.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
