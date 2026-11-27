import { readFileSync } from "node:fs";
import {
  AbiCoder,
  Contract,
  JsonRpcProvider,
  Wallet,
  computeAddress,
  keccak256,
  parseEther,
  toBeHex,
  toUtf8Bytes,
} from "ethers";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";
import { buildApp } from "../src/app.js";
import { EvmRelayerAdapter, pollVaultEvents } from "../src/adapters/evmRelayerAdapter.js";
import { StaticQiePassAdapter } from "../src/adapters/qiePassAdapter.js";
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
const VAULT_ADDRESS = "0x7D98B5AC2C8E7aFeE66A73034F64a2Eb85EEFcd8";
const MOCK_QUSDC_ADDRESS = "0x4eB9Ad93f84Fd37f75D2dEf3b3C7B64192978A09";
const KEYSTORE_PATH = "/home/ubuntu/.foundry/keystores/qie-deployer";
const PASS_PATH = "/home/ubuntu/.foundry/.qie-deployer-pass";

const MOCK_QUSDC_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount) external",
];

const VAULT_ABI = [
  "function createAndFundDeal(bytes32 dealId, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds) external",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt) external",
  "function approveLeg(bytes32 dealId, uint8 legIndex) external",
];

async function main() {
  const provider = new JsonRpcProvider(RPC_URL);
  const keystoreJson = readFileSync(KEYSTORE_PATH, "utf8");
  const password = readFileSync(PASS_PATH, "utf8").trim();
  const decrypted = await Wallet.fromEncryptedJson(keystoreJson, password);

  // 5 Distinct Business Wallets
  const acme = new Wallet(decrypted.privateKey, provider); // Buyer / Originator
  const supplier = Wallet.createRandom(); // Leg 0: Factory
  const freight = Wallet.createRandom(); // Leg 1: Logistics Carrier
  const qa = new Wallet(Wallet.createRandom().privateKey, provider); // Co-Approver (2-of-2)
  const auditor = Wallet.createRandom(); // Compliance Observer

  console.log("=== 5-WALLET B2B IMPORT/EXPORT FLOW (QIE TESTNET 1983) ===");
  console.log("acme.qie     (Buyer)   :", acme.address);
  console.log("supplier.qie (Factory) :", supplier.address);
  console.log("freight.qie  (Carrier) :", freight.address);
  console.log("qa.qie       (QA Appr) :", qa.address);
  console.log("auditor.qie  (Auditor) :", auditor.address);

  // Fund qa.qie with 0.002 QIE for on-chain 2-of-2 approveLeg tx
  const qaGasTx = await acme.sendTransaction({ to: qa.address, value: parseEther("0.002") });
  await qaGasTx.wait();
  console.log("Funded qa.qie gas tx   :", qaGasTx.hash);

  const KEYS = {
    ACME: "qie_live_acme_01",
    SUP: "qie_live_sup_02",
    FRT: "qie_live_frt_03",
    QA: "qie_live_qa_04",
    AUD: "qie_live_aud_05",
  };

  const app = await buildApp({
    dbPath: ":memory:",
    apiKeys: {
      [KEYS.ACME]: { actorAddress: acme.address, qieId: "acme.qie" },
      [KEYS.SUP]: { actorAddress: supplier.address, qieId: "supplier.qie" },
      [KEYS.FRT]: { actorAddress: freight.address, qieId: "freight.qie" },
      [KEYS.QA]: { actorAddress: qa.address, qieId: "qa.qie" },
      [KEYS.AUD]: { actorAddress: auditor.address, qieId: "auditor.qie" },
    },
    qiePassAdapter: new StaticQiePassAdapter([
      acme.address,
      supplier.address,
      freight.address,
      qa.address,
      auditor.address,
    ]),
    compliancePolicy: {
      requireKycAboveBaseUnits: "50000000", // 50 QUSDC
      travelRuleThresholdBaseUnits: "50000000",
    },
    relayerAdapter: new EvmRelayerAdapter(RPC_URL, VAULT_ADDRESS, acme.privateKey),
  });

  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const acmeClient = new ChartaClient({ baseUrl, apiKey: KEYS.ACME, signer: acme });
  const supClient = new ChartaClient({ baseUrl, apiKey: KEYS.SUP, signer: supplier });
  const frtClient = new ChartaClient({ baseUrl, apiKey: KEYS.FRT, signer: freight });
  const audClient = new ChartaClient({ baseUrl, apiKey: KEYS.AUD, signer: auditor });

  try {
    // 1. Establish .qie Businesses
    await acmeClient.establishBusiness({
      qieId: "acme.qie",
      legalName: "Acme Global Imports Pte Ltd",
      jurisdiction: "SG",
      spendingPubKey: decrypted.signingKey.publicKey,
    });
    await supClient.establishBusiness({
      qieId: "supplier.qie",
      legalName: "Shenzhen Precision Mfg Co",
      jurisdiction: "CN",
      spendingPubKey: supplier.signingKey.publicKey,
    });
    await frtClient.establishBusiness({
      qieId: "freight.qie",
      legalName: "Pacific Freight & Customs",
      jurisdiction: "HK",
      spendingPubKey: freight.signingKey.publicKey,
    });
    console.log("\n[1] Established acme.qie, supplier.qie, freight.qie");

    // 2. Pick field-compatible dealId so Leg 1 can run live Groth16 JoinSplit on the same deal
    const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
    let dealId = "";
    let dealIdBytes32 = "";
    for (let i = 0; i < 100; i++) {
      const candidate = `IMPORT-PO-${Date.now()}-${i}`;
      const h = keccak256(toUtf8Bytes(candidate));
      if (BigInt(h) < SNARK_FIELD) {
        dealId = candidate;
        dealIdBytes32 = h;
        break;
      }
    }
    if (!dealId) throw new Error("Could not find field-compatible dealId");

    const expiresAt = Math.floor(Date.now() / 1000) + 7200;
    const totalAmount = 100_000_000n; // 100.00 MockQUSDC (70 Factory + 20 Freight + 10 Margin)

    const created = (await acmeClient.createDeal(
      {
        dealId,
        expiresAt,
        requireVerifiedKyc: true,
        legs: [
          {
            legIndex: 0,
            title: "Factory Goods (1,000 units)",
            actorQieId: "supplier.qie",
            observerAddresses: [auditor.address],
            amountBaseUnits: "70000000",
            approvalThreshold: 2, // 2-of-2: acme.qie + qa.qie
            approverAddresses: [acme.address, qa.address],
            terms: {
              incoterms: "FOB Shenzhen",
              unitPrice: "$70.00/unit",
              buyerResaleMargin: "$10,000.00 (CONFIDENTIAL)",
            },
            encryptedTermsBlob: encryptEnvelope(
              supplier.signingKey.publicKey,
              JSON.stringify({ batch: "SZ-2026-A", wireNote: "Factory release" })
            ),
            redactedFieldsForActor: ["buyerResaleMargin"],
            redactedFieldsForObserver: ["buyerResaleMargin", "unitPrice"],
          },
          {
            legIndex: 1,
            title: "Ocean Freight & Customs",
            actorQieId: "freight.qie",
            observerAddresses: [auditor.address],
            amountBaseUnits: "20000000",
            approvalThreshold: 1,
            approverAddresses: [acme.address],
            terms: {
              route: "Shenzhen -> Singapore",
              buyerResaleMargin: "$10,000.00 (CONFIDENTIAL)",
            },
            redactedFieldsForActor: ["buyerResaleMargin"],
            redactedFieldsForObserver: ["buyerResaleMargin", "route"],
          },
          {
            legIndex: 2,
            title: "Buyer Treasury Margin Rebate",
            actorQieId: "acme.qie",
            observerAddresses: [],
            amountBaseUnits: "10000000",
            approvalThreshold: 1,
            approverAddresses: [acme.address],
            terms: { internalMargin: "10.00%" },
            redactedFieldsForActor: [],
            redactedFieldsForObserver: ["internalMargin"],
          },
        ],
      },
      `idem-${dealId}`
    )) as { dealId: string; dealIdBytes32: string; dealRoot: string };

    console.log("\n[2] Created 3-leg deal:", created.dealId, "| Root:", created.dealRoot);

    // 3. Side-by-Side Scoped Views
    const acmeView = (await acmeClient.getScopedView(dealId)) as { legs: Array<Record<string, unknown>> };
    const supView = (await supClient.getScopedView(dealId)) as {
      legs: Array<{
        legIndex: number;
        amountBaseUnits: string;
        terms: Record<string, string>;
        encryptedTermsBlob: string;
        merkleLeaf: string;
        merkleProof: string[];
        stealthEnvelope: {
          stealthAddress: string;
          ephemeralPubKey: string;
          salt: string;
          commitment: string;
          nullifier: string;
        };
      }>;
    };
    const frtView = (await frtClient.getScopedView(dealId)) as {
      legs: Array<{
        legIndex: number;
        amountBaseUnits: string;
        terms: Record<string, string>;
        stealthEnvelope: { stealthAddress: string; commitment: string };
      }>;
    };
    const audView = (await audClient.getScopedView(dealId)) as {
      legs: Array<{ legIndex: number; terms: Record<string, string> }>;
    };

    console.log("\n[3] SIDE-BY-SIDE SCOPED VIEWS:");
    console.log("  - acme.qie sees legs    :", acmeView.legs.length, "(all 3 legs)");
    console.log(
      "  - supplier.qie sees     :",
      supView.legs.length,
      "leg | amount:",
      supView.legs[0].amountBaseUnits,
      "| terms:",
      JSON.stringify(supView.legs[0].terms)
    );
    console.log(
      "  - freight.qie sees      :",
      frtView.legs.length,
      "leg | amount:",
      frtView.legs[0].amountBaseUnits,
      "| terms:",
      JSON.stringify(frtView.legs[0].terms)
    );
    console.log(
      "  - auditor.qie sees      :",
      audView.legs.length,
      "legs | leg0 terms:",
      JSON.stringify(audView.legs[0].terms),
      "| leg1 terms:",
      JSON.stringify(audView.legs[1].terms)
    );

    // Verify E2EE decrypt, Merkle proof & Stealth Key for supplier.qie
    const leg0 = supView.legs[0];
    const decryptedBlob = decryptEnvelope(supplier.signingKey.privateKey, leg0.encryptedTermsBlob);
    if (!verifyMerkleProof(leg0.merkleLeaf, leg0.merkleProof, created.dealRoot)) {
      throw new Error("Leg 0 Merkle proof failed");
    }
    const supStealthPriv = deriveStealthPrivateKey(
      supplier.signingKey.privateKey,
      leg0.stealthEnvelope.ephemeralPubKey
    );
    if (computeAddress(supStealthPriv).toLowerCase() !== leg0.stealthEnvelope.stealthAddress.toLowerCase()) {
      throw new Error("Supplier stealth key mismatch");
    }
    console.log("  - supplier.qie E2EE blob:", decryptedBlob, "| Stealth:", leg0.stealthEnvelope.stealthAddress);

    // 4. Prepare Poseidon Commitment for Leg 1 (JoinSplit 20.00 -> 15.00 Carrier + 5.00 Customs)
    const poseidon = await buildPoseidon();
    const F = poseidon.F;
    const pHash = (arr: bigint[]): bigint => BigInt(F.toString(poseidon(arr)));
    const dealIdField = BigInt(dealIdBytes32);

    const jsInAmt = 20_000_000n;
    const jsInStealth = BigInt(frtView.legs[0].stealthEnvelope.stealthAddress);
    const jsInSalt = 555555n;
    const jsInSecret = 666666n;
    const jsInCommitment = pHash([dealIdField, 1n, jsInStealth, jsInAmt, jsInSalt]);
    const jsInNullifier = pHash([jsInCommitment, jsInSecret]);

    const jsOutAmt0 = 15_000_000n;
    const jsOutStealth0 = BigInt(Wallet.createRandom().address);
    const jsOutSalt0 = 777777n;
    const jsOutComm0 = pHash([dealIdField, 1n, jsOutStealth0, jsOutAmt0, jsOutSalt0]);

    const jsOutAmt1 = 5_000_000n;
    const jsOutStealth1 = BigInt(Wallet.createRandom().address);
    const jsOutSalt1 = 888888n;
    const jsOutComm1 = pHash([dealIdField, 1n, jsOutStealth1, jsOutAmt1, jsOutSalt1]);

    const leg2Commitment = acmeView.legs[2].stealthEnvelope
      ? (acmeView.legs[2].stealthEnvelope as { commitment: string }).commitment
      : keccak256(toUtf8Bytes("leg2"));

    // 5. Fund 100.00 MockQUSDC in ONE transaction on Testnet (1983)
    const qusdc = new Contract(MOCK_QUSDC_ADDRESS, MOCK_QUSDC_ABI, acme);
    const vaultAcme = new Contract(VAULT_ADDRESS, VAULT_ABI, acme);
    const vaultQa = new Contract(VAULT_ADDRESS, VAULT_ABI, qa);

    const bal = (await qusdc.balanceOf(acme.address)) as bigint;
    if (bal < totalAmount) {
      const mTx = await qusdc.mint(acme.address, totalAmount * 5n);
      await mTx.wait();
    }
    await (await qusdc.approve(VAULT_ADDRESS, totalAmount)).wait();
    const fundTx = await vaultAcme.createAndFundDeal(
      dealIdBytes32,
      created.dealRoot,
      totalAmount,
      expiresAt,
      [leg0.stealthEnvelope.commitment, toBeHex(jsInCommitment, 32), leg2Commitment],
      [2, 1, 1]
    );
    await fundTx.wait();
    console.log("\n[4] ONE-TX FUNDED (100.00 MockQUSDC):", fundTx.hash);

    // 6. Grant Scoped Mandates & Execute 2-of-2 Approvals
    await (await vaultAcme.grantMandate(dealIdBytes32, acme.address, 7n, totalAmount, expiresAt)).wait();
    await (await vaultAcme.grantMandate(dealIdBytes32, qa.address, 1n, 70_000_000n, expiresAt)).wait();
    await (await vaultAcme.grantMandate(dealIdBytes32, supplier.address, 1n, 70_000_000n, expiresAt)).wait();
    await (await vaultAcme.grantMandate(dealIdBytes32, freight.address, 2n, 20_000_000n, expiresAt)).wait();

    const appAcme0 = await vaultAcme.approveLeg(dealIdBytes32, 0);
    await appAcme0.wait();
    const appQa0 = await vaultQa.approveLeg(dealIdBytes32, 0);
    await appQa0.wait();
    const appAcme1 = await vaultAcme.approveLeg(dealIdBytes32, 1);
    await appAcme1.wait();
    console.log("[5] 2-of-2 Approved Leg 0 (acme.qie + qa.qie) & Leg 1:", appQa0.hash);

    const syncSvc = (app as unknown as { chainSyncService: ChainSyncService }).chainSyncService;
    await pollVaultEvents(RPC_URL, VAULT_ADDRESS, syncSvc);

    // 7. Settle Leg 0 via Gasless Stealth Claim (70.00 MockQUSDC)
    const deadline = Math.floor(Date.now() / 1000) + 1800;
    const claimSig = await supplier.signTypedData(
      { name: "ConfidentialDealVault", version: "1", chainId: 1983, verifyingContract: VAULT_ADDRESS },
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
        dealId: dealIdBytes32,
        legIndex: 0,
        stealthAddress: leg0.stealthEnvelope.stealthAddress,
        amount: 70_000_000n,
        salt: leg0.stealthEnvelope.salt,
        actor: supplier.address,
        deadline,
      }
    );
    const claimTx = await supClient.relayClaim(dealId, {
      legIndex: 0,
      stealthAddress: leg0.stealthEnvelope.stealthAddress,
      amountBaseUnits: "70000000",
      salt: leg0.stealthEnvelope.salt,
      deadline,
      signature: claimSig,
    });
    const stealthBal = (await qusdc.balanceOf(leg0.stealthEnvelope.stealthAddress)) as bigint;
    console.log("[6] Leg 0 Stealth Claim tx:", claimTx.txHash, "| Stealth bal:", stealthBal.toString());

    // 8. Settle Leg 1 via Live Groth16 JoinSplit (20.00 -> 15.00 + 5.00 confidential notes)
    const { proof } = await snarkjs.groth16.fullProve(
      {
        dealId: dealIdField.toString(),
        legIndex: "1",
        inCommitment: jsInCommitment.toString(),
        inNullifier: jsInNullifier.toString(),
        outCommitment0: jsOutComm0.toString(),
        outCommitment1: jsOutComm1.toString(),
        inAmount: jsInAmt.toString(),
        inStealthAddr: jsInStealth.toString(),
        inSalt: jsInSalt.toString(),
        inSecret: jsInSecret.toString(),
        outAmount0: jsOutAmt0.toString(),
        outStealthAddr0: jsOutStealth0.toString(),
        outSalt0: jsOutSalt0.toString(),
        outAmount1: jsOutAmt1.toString(),
        outStealthAddr1: jsOutStealth1.toString(),
        outSalt1: jsOutSalt1.toString(),
      },
      "../circuits/build/joinsplit_js/joinsplit.wasm",
      "../circuits/build/joinsplit_final.zkey"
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

    const jsTx = await frtClient.relayJoinSplit(dealId, {
      legIndex: 1,
      inCommitment: toBeHex(jsInCommitment, 32),
      inNullifier: toBeHex(jsInNullifier, 32),
      outCommitments: [toBeHex(jsOutComm0, 32), toBeHex(jsOutComm1, 32)],
      encryptedNotes: [
        encryptEnvelope(freight.signingKey.publicKey, JSON.stringify({ amount: "15000000" })),
        encryptEnvelope(decrypted.signingKey.publicKey, JSON.stringify({ amount: "5000000" })),
      ],
      proof: encodedProof,
    });
    await pollVaultEvents(RPC_URL, VAULT_ADDRESS, syncSvc);
    console.log("[7] Leg 1 Groth16 JoinSplit tx:", jsTx.txHash);

    // 9. Cross-Party Receipt Isolation (freight.qie cannot read supplier.qie receipt -> 403)
    let isolationStatus = 0;
    try {
      await frtClient.getReceipt(dealId, 0);
    } catch (err) {
      if (err instanceof QieApiError) isolationStatus = err.statusCode;
    }
    if (isolationStatus !== 403) throw new Error(`Expected 403 cross-party block, got ${isolationStatus}`);

    const supReceipt = await supClient.getReceipt(dealId, 0);
    const supXml = await supClient.getReceiptCamt054Xml(dealId, 0);
    const audDossier = await audClient.getComplianceReport(dealId);
    console.log("[8] Cross-party receipt isolation: freight.qie -> Leg 0 returned HTTP", isolationStatus);
    console.log("[9] supplier.qie camt.054 XML:", supXml.length, "bytes | settledTxHash:", supReceipt.settledTxHash);
    console.log(
      "[10] auditor.qie dossier:",
      audDossier.reportVersion,
      "| status:",
      audDossier.status,
      "| totalAmountBaseUnits:",
      audDossier.totalAmountBaseUnits
    );
    console.log("BUSINESS_FLOW_SUCCESS");
  } finally {
    await app.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
