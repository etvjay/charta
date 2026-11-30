import { readFileSync } from "node:fs";
import { JsonRpcProvider, Contract, formatUnits, id } from "../../api/node_modules/ethers/lib.esm/index.js";

// Read-only check of the mainnet refund and sweeps of the QA key. Sends nothing.
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const RPC = "https://rpc1mainnet.qie.digital/";
const VAULT = "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f";
const TOKEN = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const DEPLOYER = need("DEPLOYER_ADDRESS");
const RESULT_FILE = process.env.RESULT_FILE || new URL("./out/out-mainnet-refund-sweep.json", import.meta.url);
const result = JSON.parse(readFileSync(RESULT_FILE, "utf8"));
const QA = result.key;

const provider = new JsonRpcProvider(RPC, 1990, { staticNetwork: true });
const vault = new Contract(VAULT, ["function getDeal(bytes32 dealId) view returns (tuple(address originator, bytes32 dealRoot, uint256 totalFunded, uint256 remainingBalance, uint64 expiresAt, uint8 legCount, bool cancelled))"], provider);
const token = new Contract(TOKEN, ["function balanceOf(address) view returns (uint256)"], provider);
const transferTopic = id("Transfer(address,address,uint256)");
const lines = [];

const latest = await provider.getBlock("latest");
lines.push(`latest block ${latest.number}, time ${latest.timestamp} (${new Date(latest.timestamp * 1000).toISOString()})`);
for (const dealId of result.dealIds ?? [result.dealId]) {
  const d = await vault.getDeal(dealId);
  lines.push(`deal ${dealId}: remainingBalance ${formatUnits(d.remainingBalance, 6)} QUSDC, expiresAt ${d.expiresAt} (${new Date(Number(d.expiresAt) * 1000).toISOString()}), cancelled ${d.cancelled}`);
}
lines.push(`QA key QUSDC ${formatUnits(await token.balanceOf(QA), 6)}, QIE ${formatUnits(await provider.getBalance(QA), 18)} (wei ${await provider.getBalance(QA)})`);
lines.push(`deployer QUSDC ${formatUnits(await token.balanceOf(DEPLOYER), 6)}, QIE ${formatUnits(await provider.getBalance(DEPLOYER), 18)}`);
for (const s of result.sweeps) {
  const tx = await provider.getTransaction(s.hash);
  const r = await provider.getTransactionReceipt(s.hash);
  const b = await provider.getBlock(r.blockNumber);
  const moves = r.logs
    .filter((l) => l.address.toLowerCase() === TOKEN.toLowerCase() && l.topics[0] === transferTopic)
    .map((l) => `0x${l.topics[1].slice(26)} -> 0x${l.topics[2].slice(26)} ${formatUnits(BigInt(l.data), 6)} QUSDC`);
  lines.push(`${s.label} ${s.hash} status ${r.status} block ${r.blockNumber} time ${b.timestamp} gasLimit ${tx.gasLimit} gasUsed ${r.gasUsed} priceGwei ${formatUnits(r.gasPrice, 9)} feeWei ${r.gasUsed * r.gasPrice} ${moves.join(" | ")}`);
}
console.log(lines.join("\n"));
