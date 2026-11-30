import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Wallet, JsonRpcProvider, formatUnits } from "../../api/node_modules/ethers/lib.esm/index.js";

// One 0-value self-transfer from the mainnet QA key with a 60,000 gas limit. The gas used (21,000 expected)
// and the QIE actually paid show whether mainnet bills gas used or half the gas limit (30,000 expected).
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const RPC = "https://rpc1mainnet.qie.digital/";
const CHAIN_ID = 1990;
const QA_KEY_FILE = need("QA_KEY_FILE");
const OUT_FILE = process.env.OUT_FILE || new URL("./out/out-mainnet-floor-test.json", import.meta.url);
mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
const GAS_LIMIT = 60000n;
const MAX_GWEI = 10n * 1000000000n;

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const live = Number(BigInt(await provider.send("eth_chainId", [])));
if (live !== CHAIN_ID) throw new Error(`RPC reports chain ${live}`);
const qa = new Wallet(readFileSync(QA_KEY_FILE, "utf8").trim(), provider);

const fee = await provider.getFeeData();
if (fee.maxFeePerGas > MAX_GWEI) throw new Error("gas price above the limit");
const before = await provider.getBalance(qa.address);
const tx = await qa.sendTransaction({ to: qa.address, value: 0n, gasLimit: GAS_LIMIT, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.maxPriorityFeePerGas });
const r = await tx.wait();
const after = await provider.getBalance(qa.address);
const price = BigInt(r.gasPrice);
const used = BigInt(r.gasUsed);
const paid = before - after;
const floorGas = used > GAS_LIMIT / 2n ? used : GAS_LIMIT / 2n;
const result = {
  network: "mainnet",
  chainId: CHAIN_ID,
  hash: tx.hash,
  status: r.status,
  block: r.blockNumber,
  gasLimit: Number(GAS_LIMIT),
  gasUsed: Number(used),
  priceWei: price.toString(),
  paidWei: paid.toString(),
  billedIfGasUsed: (used * price).toString(),
  billedIfHalfLimit: (floorGas * price).toString(),
};
writeFileSync(OUT_FILE, JSON.stringify(result, null, 2));
console.log(`floor test ${tx.hash} status ${r.status} block ${r.blockNumber}`);
console.log(`gasLimit ${GAS_LIMIT}, gasUsed ${used}, price ${formatUnits(price, 9)} gwei`);
console.log(`QIE paid ${formatUnits(paid, 18)} (wei ${paid})`);
console.log(`billed if gas used: ${formatUnits(used * price, 18)} QIE; billed if max(gas used, limit/2): ${formatUnits(floorGas * price, 18)} QIE`);
process.exit(r.status === 1 ? 0 : 1);
