// Hosted deal end to end: self-serve onboarding, an API-created deal, on-chain funding and approval, a relayed claim, and the receipt.
// Usage: CHARTA_NETWORK=testnet|mainnet ORIGINATOR_KEY_FILE=... VERIFIER_KEY_FILE=... [AMOUNT=20000] node scripts/hosted-deal-e2e.mjs
// The originator needs QIE for gas and QUSDC (testnet: the mock token is minted if short). Keys are read from files and never printed.
import { readFileSync, writeFileSync } from "node:fs";
import { Contract, JsonRpcProvider, Wallet, computeAddress } from "../api/node_modules/ethers/lib.esm/index.js";
import { ChartaClient, QieApiError, decryptEnvelope, deriveStealthPrivateKey, encryptEnvelope, verifyMerkleProof } from "../sdk/dist/index.js";

const NETWORKS = {
  testnet: { rpc: "https://rpc4testnet.qie.digital", chainId: 1983, vault: "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b", token: "0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e", mock: true },
  mainnet: { rpc: "https://rpc1mainnet.qie.digital", chainId: 1990, vault: "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f", token: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5", mock: false },
};
const network = process.env.CHARTA_NETWORK ?? "testnet";
const net = NETWORKS[network];
if (!net) throw new Error("CHARTA_NETWORK must be testnet or mainnet");
const amount = BigInt(process.env.AMOUNT ?? "20000");
const readKey = (v) => readFileSync(process.env[v] ?? (() => { throw new Error("Set " + v); })(), "utf8").trim();

const provider = new JsonRpcProvider(net.rpc);
const originator = new Wallet(readKey("ORIGINATOR_KEY_FILE"), provider);
const verifier = new Wallet(readKey("VERIFIER_KEY_FILE"));
const supplier = Wallet.createRandom();
const supplierKeyFile = "/tmp/hosted-e2e-supplier-" + network + ".key";
writeFileSync(supplierKeyFile, supplier.privateKey + "\n", { mode: 0o600 });
const suffix = Date.now().toString(36);
const orgId = "acme" + suffix + ".qie", supId = "sup" + suffix + ".qie";
const step = (n, msg) => console.log(n + ". " + msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const orig = new ChartaClient({ signer: originator, network });
const sup = new ChartaClient({ signer: supplier, network });
const ver = new ChartaClient({ signer: verifier, network });

const token = new Contract(net.token, ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function mint(address,uint256)"], originator);
const vault = new Contract(net.vault, [
  "function createAndFundDeal(bytes32,bytes32,bytes32,uint256,uint64,bytes32[],uint8[])",
  "function grantMandate(bytes32,address,uint256,uint256,uint64)",
  "function approveTransfer(bytes32,uint8,bytes32)",
  "function claimApprovalDigest(bytes32,uint8,bytes32,bytes32,address,uint256) pure returns (bytes32)",
], originator);

console.log("network", network, "| originator", originator.address, "| supplier", supplier.address);
console.log("API:", await orig.listDeals().then(() => "reachable through discovery"));

await orig.establishBusiness({ qieId: orgId, legalName: "Acme Hosted E2E", jurisdiction: "SG", spendingPubKey: originator.signingKey.compressedPublicKey });
const sp = await sup.establishBusiness({ qieId: supId, legalName: "Supplier Hosted E2E", jurisdiction: "DE", spendingPubKey: supplier.signingKey.compressedPublicKey });
if (sp.operatorVerifiedAt !== null) throw new Error("a new business must start unverified");
try { await sup.issueApiKey(supplier.address, supId, "ORG_ADMIN"); throw new Error("key issued before verification"); } catch (e) { if (!(e instanceof QieApiError) || e.statusCode !== 403) throw e; }
const vp = await ver.verifyQieId(supId);
const key = await sup.issueApiKey(supplier.address, supId, "ORG_ADMIN");
step(1, "registered both businesses, key refused before verification (403), verified " + supId + " at " + vp.operatorVerifiedAt + ", key issued " + key.keyId);

const dealId = "HOSTED-" + network.toUpperCase() + "-" + Date.now();
const expiresAt = Math.floor(Date.now() / 1000) + 7200;
const secretTerms = JSON.stringify({ unitPrice: "0.01", qty: 2, ref: "INV-" + suffix });
const created = await orig.createDeal({
  dealId, expiresAt,
  legs: [{ legIndex: 0, title: "Hosted E2E payout", actorQieId: supId, observerAddresses: [], amountBaseUnits: amount.toString(), approvalThreshold: 1, approverAddresses: [originator.address], terms: { incoterms: "FOB" }, encryptedTermsBlob: encryptEnvelope(supplier.signingKey.publicKey, secretTerms), redactedFieldsForActor: [], redactedFieldsForObserver: [] }],
}, "idem-" + dealId);
step(2, "created deal " + created.dealId + " root " + created.dealRoot);

const view = await sup.getScopedView(dealId);
const leg = view.legs[0];
if (decryptEnvelope(supplier.signingKey.privateKey, leg.encryptedTermsBlob) !== secretTerms) throw new Error("terms decrypt mismatch");
if (!verifyMerkleProof(leg.merkleLeaf, leg.merkleProof, created.dealRoot)) throw new Error("merkle proof failed");
const stealthPriv = deriveStealthPrivateKey(supplier.signingKey.privateKey, leg.stealthEnvelope.ephemeralPubKey);
if (computeAddress(stealthPriv).toLowerCase() !== leg.stealthEnvelope.stealthAddress.toLowerCase()) throw new Error("stealth mismatch");
let outsider = 0;
try { await new ChartaClient({ signer: Wallet.createRandom(), network }).getScopedView(dealId); } catch (e) { outsider = e.statusCode; }
if (outsider !== 403 && outsider !== 404) throw new Error("outsider should not read the deal, got " + outsider);
step(3, "supplier read its leg, decrypted terms, verified the Merkle proof and stealth key; an outsider was refused (" + outsider + ")");

const bal = await token.balanceOf(originator.address);
if (bal < amount) {
  if (!net.mock) throw new Error("originator holds " + bal + " QUSDC, needs " + amount);
  await (await token.mint(originator.address, amount * 10n)).wait();
}
await (await token.approve(net.vault, amount)).wait();
const fund = await vault.createAndFundDeal(created.dealIdBytes32, created.dealSalt, created.dealRoot, amount, expiresAt, [leg.stealthEnvelope.commitment], [1]);
await fund.wait();
await (await vault.grantMandate(created.dealIdBytes32, supplier.address, 1n, amount, expiresAt)).wait();
await (await vault.grantMandate(created.dealIdBytes32, originator.address, 1n, amount, expiresAt)).wait();
const digest = await vault.claimApprovalDigest(created.dealIdBytes32, 0, leg.stealthEnvelope.commitment, leg.stealthEnvelope.nullifier, leg.stealthEnvelope.stealthAddress, amount);
const approve = await vault.approveTransfer(created.dealIdBytes32, 0, digest);
await approve.wait();
step(4, "funded " + fund.hash + ", mandates granted, approved " + approve.hash);

const deadline = Math.floor(Date.now() / 1000) + 1800;
const sig = await supplier.signTypedData(
  { name: "ConfidentialDealVault", version: "1", chainId: net.chainId, verifyingContract: net.vault },
  { ClaimToStealth: [{ name: "dealId", type: "bytes32" }, { name: "legIndex", type: "uint8" }, { name: "stealthAddress", type: "address" }, { name: "amount", type: "uint256" }, { name: "salt", type: "bytes32" }, { name: "actor", type: "address" }, { name: "deadline", type: "uint256" }] },
  { dealId: created.dealIdBytes32, legIndex: 0, stealthAddress: leg.stealthEnvelope.stealthAddress, amount, salt: leg.stealthEnvelope.salt, actor: supplier.address, deadline }
);
let relay;
for (let i = 0; i < 100 && !relay; i++) {
  try {
    relay = await sup.relayClaim(dealId, { legIndex: 0, stealthAddress: leg.stealthEnvelope.stealthAddress, amountBaseUnits: amount.toString(), salt: leg.stealthEnvelope.salt, deadline, signature: sig });
  } catch (e) {
    if (!(e instanceof QieApiError) || e.statusCode >= 500 && i > 90) throw e;
    if (i % 10 === 0) console.log("   waiting for the API to see the chain (" + e.statusCode + ")");
    await sleep(6000);
  }
}
if (!relay) throw new Error("relay never accepted");
step(5, "relayed claim " + relay.txHash);

const stealthBal = await token.balanceOf(leg.stealthEnvelope.stealthAddress);
if (stealthBal !== amount) throw new Error("stealth balance " + stealthBal + ", expected " + amount);
let report;
for (let i = 0; i < 60; i++) { report = await sup.getComplianceReport(dealId); if (report.status === "SETTLED") break; await sleep(6000); }
const receipt = await sup.getReceipt(dealId, 0);
step(6, "stealth address holds " + stealthBal + " base units; receipt for " + receipt.dealId + "; compliance status " + report.status);
if (report.status !== "SETTLED") throw new Error("deal not settled in the API");
console.log("HOSTED_DEAL_E2E_SUCCESS on " + network + " | supplier key saved to " + supplierKeyFile);
process.exit(0);
