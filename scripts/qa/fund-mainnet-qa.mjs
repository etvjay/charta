import { readFileSync, readdirSync } from "node:fs";
import { Wallet, JsonRpcProvider, Contract, formatUnits, parseUnits } from "../../api/node_modules/ethers/lib.esm/index.js";

// Funds the fresh mainnet QA key from the deployer: 0.02 QIE for gas and 0.01 QUSDC for the deal.
// Refuses to send unless the chain, token, gas price, keystore, and empty-key checks pass.
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const RPC = "https://rpc1mainnet.qie.digital/";
const CHAIN_ID = 1990;
const VAULT = "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f";
const DEPLOYER = need("DEPLOYER_ADDRESS");
const QA_KEY_FILE = need("QA_KEY_FILE");
const KEYSTORE_DIR = need("DEPLOYER_KEYSTORE_DIR");
const PASS_FILE = need("DEPLOYER_PASS_FILE");
const SEND_QIE = parseUnits("0.02", 18);
const SEND_QUSDC = 10000n;
const MAX_GWEI = 10n;
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 value) returns (bool)"];

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: true });
const live = Number(BigInt(await provider.send("eth_chainId", [])));
if (live !== CHAIN_ID) throw new Error(`RPC reports chain ${live}`);

const netsSrc = readFileSync(new URL("../../ui/src/app/networks.ts", import.meta.url), "utf8");
const block = netsSrc.split(/\bmainnet: \{/)[1].split("}")[0];
const uiToken = /token:\s*"(0x[0-9a-fA-F]{40})"/.exec(block)?.[1];
const TOKEN = await new Contract(VAULT, ["function settlementToken() view returns (address)"], provider).settlementToken();
if (!uiToken || TOKEN.toLowerCase() !== uiToken.toLowerCase()) throw new Error("vault token differs from the UI config");
const token = new Contract(TOKEN, ERC20, provider);

const pass = readFileSync(PASS_FILE, "utf8").trim();
let deployer = null;
for (const name of readdirSync(KEYSTORE_DIR)) {
  try {
    const w = await Wallet.fromEncryptedJson(readFileSync(`${KEYSTORE_DIR}/${name}`, "utf8"), pass);
    if (w.address.toLowerCase() === DEPLOYER.toLowerCase()) { deployer = w.connect(provider); break; }
  } catch {}
}
if (!deployer) throw new Error("deployer keystore not found");

const qa = new Wallet(readFileSync(QA_KEY_FILE, "utf8").trim());
const qaQie = await provider.getBalance(qa.address);
const qaQusdc = await token.balanceOf(qa.address);
if (qaQie !== 0n || qaQusdc !== 0n) throw new Error("QA key is not empty; refusing to fund");

const fee = await provider.getFeeData();
const price = fee.maxFeePerGas ?? fee.gasPrice;
console.log(`gas price ${formatUnits(price, 9)} gwei`);
if (price > MAX_GWEI * 1000000000n) throw new Error("gas price above the limit");

const depQie = await provider.getBalance(deployer.address);
const depQusdc = await token.balanceOf(deployer.address);
console.log(`deployer ${deployer.address}: QIE ${formatUnits(depQie, 18)}, QUSDC ${formatUnits(depQusdc, 6)}`);
if (depQie < SEND_QIE + parseUnits("0.01", 18)) throw new Error("deployer QIE too low");
if (depQusdc < SEND_QUSDC) throw new Error("deployer QUSDC too low");

const t1 = await deployer.sendTransaction({ to: qa.address, value: SEND_QIE });
const r1 = await t1.wait();
console.log(`QIE transfer ${t1.hash} status ${r1.status} block ${r1.blockNumber}`);
const tokenW = new Contract(TOKEN, ERC20, deployer);
const t2 = await tokenW.transfer(qa.address, SEND_QUSDC);
const r2 = await t2.wait();
console.log(`QUSDC transfer ${t2.hash} status ${r2.status} block ${r2.blockNumber}`);
console.log(`QA key ${qa.address}: QIE ${formatUnits(await provider.getBalance(qa.address), 18)}, QUSDC ${formatUnits(await token.balanceOf(qa.address), 6)}`);
if (r1.status !== 1 || r2.status !== 1) process.exit(1);
