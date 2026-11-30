import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Wallet, JsonRpcProvider, Contract, formatUnits } from "../../api/node_modules/ethers/lib.esm/index.js";

// Refunds the unclaimed rest of the mainnet QA deal once it has expired, then sweeps the QA key's
// QUSDC and QIE back to the deployer. The deal ID and key address come from the harness output.
// DRY=1 reads and prints the state with no wait and no sends. The QA key is never printed.
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const RPC = "https://rpc1mainnet.qie.digital/";
const CHAIN_ID = 1990;
const VAULT = "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f";
const DEPLOYER = need("DEPLOYER_ADDRESS");
const QA_KEY_FILE = need("QA_KEY_FILE");
const HARNESS_OUT = need("HARNESS_OUT");
const RESULT_FILE = process.env.RESULT_FILE || new URL("./out/out-mainnet-refund-sweep.json", import.meta.url);
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
const DRY = process.env.DRY === "1";
const MARGIN_S = 60n;
const MAX_GWEI = 10n * 1000000000n;
const ZERO = "0x0000000000000000000000000000000000000000";
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 value) returns (bool)"];
const VAULT_ABI = [
  "function settlementToken() view returns (address)",
  "function getDeal(bytes32 dealId) view returns (tuple(address originator, bytes32 dealRoot, uint256 totalFunded, uint256 remainingBalance, uint64 expiresAt, uint8 legCount, bool cancelled))",
  "function refundExpiredDeal(bytes32 dealId)",
];

const netsSrc = readFileSync(new URL("../../ui/src/app/networks.ts", import.meta.url), "utf8");
const uiBlock = netsSrc.split(/\bmainnet: \{/)[1].split("}")[0];
const uiToken = /token:\s*"(0x[0-9a-fA-F]{40})"/.exec(uiBlock)?.[1];

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const live = Number(BigInt(await provider.send("eth_chainId", [])));
if (live !== CHAIN_ID) throw new Error(`RPC reports chain ${live}`);

const vault = new Contract(VAULT, VAULT_ABI, provider);
const TOKEN = await vault.settlementToken();
if (!uiToken || TOKEN.toLowerCase() !== uiToken.toLowerCase()) throw new Error("vault token differs from the UI config");
const token = new Contract(TOKEN, ERC20, provider);

const harness = JSON.parse(readFileSync(HARNESS_OUT, "utf8"));
if (harness.network !== "mainnet" || harness.chainId !== CHAIN_ID) throw new Error("harness output is not a mainnet run");
const qa = new Wallet(readFileSync(QA_KEY_FILE, "utf8").trim(), provider);
if (qa.address.toLowerCase() !== harness.creator.toLowerCase()) throw new Error("QA key does not match the harness output");

// The deals to refund. DEAL_IDS lists them, comma separated, when the run file holds only the latest one.
const listed = (process.env.DEAL_IDS || harness.dealId || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (!listed.length) throw new Error("no deal to refund");

const result = { network: "mainnet", chainId: CHAIN_ID, key: qa.address, dealId: null, dealIds: listed, refunds: [], sweeps: [], ok: false };
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));
const send = async (label, txPromise) => {
  const tx = await txPromise;
  const r = await tx.wait();
  console.log(`${label} ${tx.hash} status ${r.status} block ${r.blockNumber}`);
  result.sweeps.push({ label, hash: tx.hash, status: r.status, block: r.blockNumber, gasUsed: Number(r.gasUsed) });
  save();
  if (r.status !== 1) throw new Error(`${label} failed`);
  return r;
};

for (const dealId of listed) {
  let d = await vault.getDeal(dealId);
  if (d.originator.toLowerCase() === ZERO) {
    console.log(`deal ${dealId}: not found on chain; no refund`);
    continue;
  }
  console.log(`deal ${dealId}: originator is QA key ${d.originator.toLowerCase() === qa.address.toLowerCase()}, remainingBalance ${formatUnits(d.remainingBalance, 6)} QUSDC, expiresAt ${d.expiresAt}, cancelled ${d.cancelled}`);
  if (d.originator.toLowerCase() !== qa.address.toLowerCase()) throw new Error("deal originator is not the QA key");
  if (!DRY && d.remainingBalance > 0n && !d.cancelled) {
    let t = BigInt((await provider.getBlock("latest")).timestamp);
    const due = BigInt(d.expiresAt) + MARGIN_S;
    console.log(`chain time ${t}, refund allowed after ${due}`);
    while (t <= due) {
      console.log(`waiting ${due - t} s for the deal to expire`);
      await new Promise((r) => setTimeout(r, Math.min(Number(due - t), 120) * 1000));
      t = BigInt((await provider.getBlock("latest")).timestamp);
    }
    const fee = await provider.getFeeData();
    const price = fee.maxFeePerGas ?? fee.gasPrice;
    if (price > MAX_GWEI) throw new Error("gas price above the limit");
    const amount = d.remainingBalance;
    const before = await token.balanceOf(qa.address);
    await send(`refundExpiredDeal ${dealId}`, new Contract(VAULT, VAULT_ABI, qa).refundExpiredDeal(dealId));
    d = await vault.getDeal(dealId);
    const gained = (await token.balanceOf(qa.address)) - before;
    result.refunds.push({ dealId, amount: amount.toString(), gained: gained.toString(), remainingAfter: d.remainingBalance.toString(), cancelled: d.cancelled });
    console.log(`refund gained ${formatUnits(gained, 6)} QUSDC, remaining ${d.remainingBalance}, cancelled ${d.cancelled}`);
    if (gained !== amount || d.remainingBalance !== 0n || !d.cancelled) throw new Error("refund did not match the deal state");
  } else {
    result.refunds.push({ dealId, amount: d.remainingBalance.toString(), gained: "0", remainingAfter: d.remainingBalance.toString(), cancelled: d.cancelled });
  }
}

if (!DRY) {
  const qusdc = await token.balanceOf(qa.address);
  if (qusdc > 0n) await send("sweep QUSDC", new Contract(TOKEN, ERC20, qa).transfer(DEPLOYER, qusdc));
  const fee = await provider.getFeeData();
  const maxFee = fee.maxFeePerGas;
  const value = (await provider.getBalance(qa.address)) - 21000n * maxFee;
  if (value > 0n) await send("sweep QIE", qa.sendTransaction({ to: DEPLOYER, value, gasLimit: 21000n, maxFeePerGas: maxFee, maxPriorityFeePerGas: fee.maxPriorityFeePerGas }));
}

const endQusdc = await token.balanceOf(qa.address);
const endQie = await provider.getBalance(qa.address);
result.end = { qusdc: endQusdc.toString(), qie: endQie.toString() };
result.ok = DRY || endQusdc === 0n;
if (!DRY) save();
console.log(`QA key end state: QUSDC ${formatUnits(endQusdc, 6)}, QIE ${formatUnits(endQie, 18)}`);
console.log(DRY ? "DRY RUN: no sends" : result.ok ? "ALL PASS" : "SOME FAILED");
process.exit(result.ok ? 0 : 1);
