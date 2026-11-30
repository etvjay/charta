import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Contract, JsonRpcProvider, Wallet, computeAddress } from "ethers";
import { buildApp } from "../src/app.js";
import { EvmRelayerAdapter, pollVaultEvents } from "../src/adapters/evmRelayerAdapter.js";
import type { ChainSyncService } from "../src/services/chainSyncService.js";
import {
  ChartaClient,
  QieApiError,
  deriveStealthPrivateKey,
  encryptEnvelope,
  decryptEnvelope,
  verifyMerkleProof,
} from "../../sdk/dist/index.js";

const RPC_URL = "https://rpc4testnet.qie.digital";
// Deployed addresses change on every redeploy. Pass the current ones; the script refuses stale defaults.
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to the current Testnet 1983 deployment`);
  return value;
}
const VAULT_ADDRESS = requireEnv("CHARTA_VAULT_ADDRESS");
const MOCK_QUSDC_ADDRESS = requireEnv("CHARTA_QUSDC_ADDRESS");
const KEYSTORE_PATH = join(homedir(), ".foundry", "keystores", "qie-deployer");
const PASS_PATH = join(homedir(), ".foundry", ".qie-deployer-pass");

const MOCK_QUSDC_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount) external",
];

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds) external",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt) external",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external",
  "function claimApprovalDigest(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount) external pure returns (bytes32)",
  "function getTransferApprovalCount(bytes32 dealId, uint8 legIndex, bytes32 transferDigest) external view returns (uint8)",
];


/**
 * The API applies only blocks with CHAIN_CONFIRMATIONS (12 by default) on top of the head, so a sync
 * right after a transaction misses it. Poll until the applied range reaches that transaction's block.
 */
async function syncThroughTx(syncSvc: ChainSyncService, txHash: string) {
  const receipt = await new JsonRpcProvider(RPC_URL).waitForTransaction(txHash);
  if (!receipt) throw new Error(`No receipt for ${txHash}`);
  for (let attempt = 0; attempt < 200; attempt++) {
    const sync = await pollVaultEvents(RPC_URL, VAULT_ADDRESS, syncSvc, { expectedChainId: 1983 });
    if (sync.toBlock >= receipt.blockNumber) return sync;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`Chain sync did not reach block ${receipt.blockNumber}`);
}

async function main() {
  const provider = new JsonRpcProvider(RPC_URL);
  const keystoreJson = readFileSync(KEYSTORE_PATH, "utf8");
  const password = readFileSync(PASS_PATH, "utf8").trim();
  const decrypted = await Wallet.fromEncryptedJson(keystoreJson, password);
  const deployer = new Wallet(decrypted.privateKey, provider);
  const supplier = Wallet.createRandom();
  // Operator verifier for QIE IDs: a separate key that never originates or receives deals (RT-B-001).
  const verifier = Wallet.createRandom();

  console.log("Deployer / Originator:", deployer.address);
  console.log("Supplier:", supplier.address);

  const ORIG_KEY = "qie_live_rehearsal_orig";
  const SUP_KEY = "qie_live_rehearsal_sup";
  const VER_KEY = "qie_live_rehearsal_ver";

  const app = await buildApp({
    dbPath: ":memory:",
    verifierAddresses: [verifier.address],
    apiKeys: {
      [ORIG_KEY]: { actorAddress: deployer.address, qieId: "acme.qie" },
      [SUP_KEY]: { actorAddress: supplier.address, qieId: "supplier.qie" },
      [VER_KEY]: { actorAddress: verifier.address, qieId: "verifier.qie" },
    },
    relayerAdapter: new EvmRelayerAdapter(RPC_URL, VAULT_ADDRESS, deployer.privateKey),
  });

  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  console.log("Charta API listening on:", baseUrl);

  try {
    const origClient = new ChartaClient({ baseUrl, apiKey: ORIG_KEY, signer: deployer });
    const supClient = new ChartaClient({ baseUrl, apiKey: SUP_KEY, signer: supplier });
    const verClient = new ChartaClient({ baseUrl, apiKey: VER_KEY, signer: verifier });

    // 1. Establish .qie business profiles
    await origClient.establishBusiness({
      qieId: "acme.qie",
      legalName: "Acme Global Imports",
      jurisdiction: "SG",
      spendingPubKey: decrypted.signingKey.publicKey,
    });
    await supClient.establishBusiness({
      qieId: "supplier.qie",
      legalName: "Supplier Precision GmbH",
      jurisdiction: "DE",
      spendingPubKey: supplier.signingKey.publicKey,
    });
    // Payouts need an operator-verified QIE ID. The separate verifier key verifies supplier.qie (RT-B-001).
    await verClient.verifyQieId("supplier.qie");
    console.log("1. Established acme.qie & supplier.qie; verified supplier.qie");

    // 2. Create Deal via charta-sdk referencing actorQieId
    const dealId = `CHARTA-REHEARSAL-${Date.now()}`;
    const expiresAt = Math.floor(Date.now() / 1000) + 7200;
    const amountBaseUnits = "25000000"; // 25.00 MockQUSDC (6 decimals)
    const secretTerms = JSON.stringify({ unitPrice: "2.50", qty: 10, ref: "INV-2026" });

    // The API returns dealIdBytes32 and dealSalt. The originator passes both to createAndFundDeal.
    const created = (await origClient.createDeal(
      {
        dealId,
        expiresAt,
        legs: [
          {
            legIndex: 0,
            title: "Precision Components",
            actorQieId: "supplier.qie",
            observerAddresses: [],
            amountBaseUnits,
            approvalThreshold: 1,
            approverAddresses: [deployer.address],
            terms: { incoterms: "FOB" },
            encryptedTermsBlob: encryptEnvelope(supplier.signingKey.publicKey, secretTerms),
            redactedFieldsForActor: [],
            redactedFieldsForObserver: [],
          },
        ],
      },
      `idem-${dealId}`
    )) as { dealId: string; dealIdBytes32: string; dealSalt: string; dealRoot: string };

    console.log("2. Created deal in Charta API:", created.dealId, "root:", created.dealRoot);

    // 3. Supplier fetches scoped view, decrypts E2EE terms, verifies Merkle proof & stealth key
    const view = (await supClient.getScopedView(dealId)) as {
      legs: Array<{
        merkleLeaf: string;
        merkleProof: string[];
        encryptedTermsBlob: string;
        stealthEnvelope: {
          stealthAddress: string;
          ephemeralPubKey: string;
          salt: string;
          commitment: string;
          nullifier: string;
        };
      }>;
    };
    const leg = view.legs[0];
    const plainTerms = decryptEnvelope(supplier.signingKey.privateKey, leg.encryptedTermsBlob);
    if (plainTerms !== secretTerms) throw new Error("E2EE decryption mismatch");
    if (!verifyMerkleProof(leg.merkleLeaf, leg.merkleProof, created.dealRoot)) {
      throw new Error("Merkle proof verification failed");
    }
    const stealthPriv = deriveStealthPrivateKey(
      supplier.signingKey.privateKey,
      leg.stealthEnvelope.ephemeralPubKey
    );
    if (computeAddress(stealthPriv).toLowerCase() !== leg.stealthEnvelope.stealthAddress.toLowerCase()) {
      throw new Error("Stealth address derivation mismatch");
    }
    console.log("3. Scoped view, E2EE decrypt, Merkle proof & stealth key verified:", leg.stealthEnvelope.stealthAddress);

    // 4. Fund & approve on live QIE Testnet (1983)
    const qusdc = new Contract(MOCK_QUSDC_ADDRESS, MOCK_QUSDC_ABI, deployer);
    const vault = new Contract(VAULT_ADDRESS, VAULT_ABI, deployer);

    const bal = (await qusdc.balanceOf(deployer.address)) as bigint;
    if (bal < BigInt(amountBaseUnits)) {
      const mintTx = await qusdc.mint(deployer.address, BigInt(amountBaseUnits) * 10n);
      await mintTx.wait();
      console.log("Minted MockQUSDC:", mintTx.hash);
    }

    const approveTx = await qusdc.approve(VAULT_ADDRESS, BigInt(amountBaseUnits));
    await approveTx.wait();

    const fundTx = await vault.createAndFundDeal(
      created.dealIdBytes32,
      created.dealSalt,
      created.dealRoot,
      BigInt(amountBaseUnits),
      expiresAt,
      [leg.stealthEnvelope.commitment],
      [1]
    );
    await fundTx.wait();
    console.log("4a. On-chain createAndFundDeal tx:", fundTx.hash);

    const m1 = await vault.grantMandate(created.dealIdBytes32, supplier.address, 1n, BigInt(amountBaseUnits), expiresAt);
    await m1.wait();
    const m2 = await vault.grantMandate(created.dealIdBytes32, deployer.address, 1n, BigInt(amountBaseUnits), expiresAt);
    await m2.wait();
    const claimDigest = await vault.claimApprovalDigest(
      created.dealIdBytes32,
      0,
      leg.stealthEnvelope.commitment,
      leg.stealthEnvelope.nullifier,
      leg.stealthEnvelope.stealthAddress,
      BigInt(amountBaseUnits)
    );
    const appTx = await vault.approveTransfer(created.dealIdBytes32, 0, claimDigest);
    await appTx.wait();
    console.log("4b. On-chain mandates & approveTransfer(claim digest) tx:", appTx.hash);

    // 5. Sync on-chain events into Charta API
    const syncSvc = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
    const sync1 = await syncThroughTx(syncSvc, appTx.hash);
    console.log("5. Synced chain events:", sync1);

    // 6. Supplier signs EIP-712 ClaimToStealth and relays via Charta API
    const deadline = Math.floor(Date.now() / 1000) + 1800;
    const claimSig = await supplier.signTypedData(
      {
        name: "ConfidentialDealVault",
        version: "1",
        chainId: 1983,
        verifyingContract: VAULT_ADDRESS,
      },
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
        dealId: created.dealIdBytes32,
        legIndex: 0,
        stealthAddress: leg.stealthEnvelope.stealthAddress,
        amount: BigInt(amountBaseUnits),
        salt: leg.stealthEnvelope.salt,
        actor: supplier.address,
        deadline,
      }
    );

    const relayRes = await supClient.relayClaim(dealId, {
      legIndex: 0,
      stealthAddress: leg.stealthEnvelope.stealthAddress,
      amountBaseUnits,
      salt: leg.stealthEnvelope.salt,
      deadline,
      signature: claimSig,
    });
    console.log("6. Relayed claimToStealthBySig tx:", relayRes.txHash);

    // 7. Re-sync settled event & verify stealth balance, receipt & compliance dossier
    const sync2 = await syncThroughTx(syncSvc, relayRes.txHash);
    const stealthBal = (await qusdc.balanceOf(leg.stealthEnvelope.stealthAddress)) as bigint;
    console.log("7. Synced settlement:", sync2, "| On-chain stealth MockQUSDC balance:", stealthBal.toString());
    if (stealthBal !== BigInt(amountBaseUnits)) {
      throw new Error(`Expected stealth balance ${amountBaseUnits}, got ${stealthBal.toString()}`);
    }

    const receipt = await supClient.getReceipt(dealId, 0);
    const camt054 = await supClient.getReceiptCamt054Xml(dealId, 0);
    const report = await supClient.getComplianceReport(dealId);
    console.log("8. Receipt verified:", receipt.dealId, "| camt.054 bytes:", camt054.length);
    console.log("9. Compliance dossier:", report.reportVersion, "| status:", report.status, "| total:", report.totalAmountBaseUnits);
    if (report.status !== "SETTLED") {
      throw new Error(`Expected synced deal status SETTLED, got ${String(report.status)}`);
    }

    // 10. API policy: an API-created deal takes no JoinSplit relay, because its keccak256 commitments cannot be
    //     proven in the JoinSplit circuit. Confirm the refusal live. The on-chain PLONK JoinSplit runs in
    //     scripts/testnet-joinsplit-e2e.mjs against an on-chain-only deal.
    let relayStatus = 0;
    try {
      await supClient.relayJoinSplit(dealId, {
        legIndex: 0,
        inCommitment: "0x" + "33".repeat(32),
        inNullifier: "0x" + "44".repeat(32),
        outCommitments: ["0x" + "55".repeat(32), "0x" + "66".repeat(32)],
        encryptedNotes: ["0xaa", "0xbb"],
        proof: "0x" + "12".repeat(64),
      });
    } catch (err) {
      if (err instanceof QieApiError) relayStatus = err.statusCode;
      else throw err;
    }
    if (relayStatus !== 409) {
      throw new Error(`Expected HTTP 409 for a JoinSplit relay on an API-created deal, got ${relayStatus}`);
    }
    console.log("10. JoinSplit relay refused for API-created deal: HTTP", relayStatus);
    console.log("REHEARSAL_SUCCESS");
  } finally {
    await app.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
