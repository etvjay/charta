import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Wallet, JsonRpcProvider, Contract, Interface, getBytes, formatUnits } from "../../api/node_modules/ethers/lib.esm/index.js";
import puppeteer from "puppeteer-core";

// Stub-wallet QA for the hosted Charta UI on QIE Testnet (1983) or QIE Mainnet (1990).
// Env: NETWORK=testnet|mainnet; MODE=estimate-fail (default: the stub refuses contract gas estimates),
// baseline, or strict; FULL=1 splits the note and withdraws the change, FULL=0 withdraws the whole note;
// DEAL_QUSDC, SPLIT_QUSDC, DAYS (expiry in days); QA_KEY_FILE (0600, outside the repo, never printed); CHROME_PATH (Chromium binary); OUT_FILE (optional JSON path, no keys).
// Every check that can stop a mainnet run without a send runs before the first send.
const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};
const NETS = {
  testnet: { chainId: 1983, rpc: "https://rpc4testnet.qie.digital", vault: "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b" },
  mainnet: { chainId: 1990, rpc: "https://rpc1mainnet.qie.digital/", vault: "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f" },
};
const NETWORK = process.env.NETWORK || "testnet";
const net = NETS[NETWORK];
if (!net) throw new Error("NETWORK must be testnet or mainnet");
const UI = process.env.UI_URL || "https://charta.pages.dev";
const PREFLIGHT = process.env.PREFLIGHT === "1"; // opens the UI on the network and stops before any funding
const MODE = process.env.MODE || "estimate-fail";
const FULL = process.env.FULL === "1";
const DEAL = process.env.DEAL_QUSDC || "0.01";
const SPLIT = process.env.SPLIT_QUSDC || "0.004";
const DAYS = process.env.DAYS || "7";
const KEY_FILE = need("QA_KEY_FILE");
const CHROME_PATH = need("CHROME_PATH");
const OUT_DIR = new URL("./out/", import.meta.url);
mkdirSync(OUT_DIR, { recursive: true });
const OUT_FILE = process.env.OUT_FILE || new URL(`./out-${NETWORK}-${Date.now()}.json`, OUT_DIR);

const toUnits = (s) => {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new Error("bad amount " + s);
  return BigInt(m[1]) * 1000000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
};
const DEAL_U = toUnits(DEAL);
const SPLIT_U = FULL ? toUnits(SPLIT) : 0n;
const WITHDRAW_U = DEAL_U - SPLIT_U;
if (FULL && (SPLIT_U <= 0n || SPLIT_U >= DEAL_U)) throw new Error("split must be above zero and below the deal amount");
const show = (u) => formatUnits(u, 6).replace(/\.?0+$/, "");

const IFACE = new Interface([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds)",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt)",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest)",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof)",
  "function claimWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount, bytes proof, bytes32[] publicInputs)",
]);
const NAMES = Object.fromEntries(["approve", "mint", "createAndFundDeal", "grantMandate", "approveTransfer", "transferConfidentialNoteWithZKProof", "claimWithZKProof"].map((n) => [IFACE.getFunction(n).selector, n]));
const nameOf = (data) => NAMES[(data || "0x").slice(0, 10)] ?? "other";
const TOKEN_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
];
const VAULT_ABI = ["function settlementToken() view returns (address)"];

// The UI config holds the token and vault for each network. The harness must match them before it sends anything.
const netsSrc = readFileSync(new URL("../../ui/src/app/networks.ts", import.meta.url), "utf8");
const block = netsSrc.split(new RegExp(`\\b${NETWORK}: \\{`))[1].split("}")[0];
const uiVault = /vault:\s*"(0x[0-9a-fA-F]{40})"/.exec(block)?.[1];
const uiToken = /token:\s*"(0x[0-9a-fA-F]{40})"/.exec(block)?.[1];
if (!uiToken || uiVault?.toLowerCase() !== net.vault.toLowerCase()) throw new Error("harness vault differs from the UI config");

const provider = new JsonRpcProvider(net.rpc, net.chainId, { staticNetwork: true });
const wallet = new Wallet(readFileSync(KEY_FILE, "utf8").trim(), provider);
const recipient = Wallet.createRandom();
const token = new Contract(uiToken, TOKEN_ABI, provider);
const vault = new Contract(net.vault, VAULT_ABI, provider);

const live = Number(BigInt(await provider.send("eth_chainId", [])));
if (live !== net.chainId) throw new Error(`RPC reports chain ${live}, expected ${net.chainId}`);
if ((await vault.settlementToken()).toLowerCase() !== uiToken.toLowerCase()) throw new Error("vault settlement token differs from the UI config");

let qie = await provider.getBalance(wallet.address);
let qusdc = await token.balanceOf(wallet.address);
const allowance0 = await token.allowance(wallet.address, net.vault);
console.log(`QA key ${wallet.address}: QIE ${formatUnits(qie, 18)}, QUSDC ${show(qusdc)}, allowance ${allowance0}`);
if (NETWORK === "mainnet" && !PREFLIGHT) {
  if (qie < 6000000000000000n) throw new Error("QA key needs at least 0.006 QIE for gas");
  if (qusdc < DEAL_U) throw new Error("QA key QUSDC is below the deal amount");
  if (allowance0 !== 0n) throw new Error("QA key must start with zero allowance");
} else if (NETWORK === "testnet" && allowance0 > 0n) {
  await (await new Contract(uiToken, TOKEN_ABI, wallet).approve(net.vault, 0n)).wait();
  console.log("setup: cleared allowance", allowance0.toString());
}

const sent = [];
const stats = { estimates: 0, estimateFailures: 0 };
let ok = true;
const check = (name, pass, extra = "") => {
  console.log((pass ? "PASS " : "FAIL ") + name + (pass ? "" : " :: " + extra));
  if (!pass) ok = false;
};

const handler = async (method, params) => {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [wallet.address];
    case "personal_sign":
      return wallet.signMessage(getBytes(params[0]));
    case "eth_signTypedData_v4": {
      const t = JSON.parse(params[1]);
      const types = { ...t.types };
      delete types.EIP712Domain;
      return wallet.signTypedData(t.domain, types, t.message);
    }
    case "wallet_switchEthereumChain":
      if (String(params[0]?.chainId).toLowerCase() === "0x" + net.chainId.toString(16)) return null;
      throw Object.assign(new Error("Unrecognized chain ID"), { code: 4902 });
    case "eth_estimateGas": {
      const tx = params[0];
      stats.estimates++;
      if (MODE !== "baseline" && tx.data && tx.data !== "0x") {
        stats.estimateFailures++;
        throw Object.assign(new Error("internal error"), { code: -32603 });
      }
      return provider.send(method, params);
    }
    case "eth_sendTransaction": {
      if (PREFLIGHT) throw Object.assign(new Error("preflight: sends are disabled"), { code: -32000 });
      const p = params[0];
      if (MODE === "strict" && !p.gas) throw Object.assign(new Error("gas estimation unavailable"), { code: -32603 });
      const tx = await wallet.sendTransaction({ to: p.to, data: p.data, value: p.value ? BigInt(p.value) : undefined, gasLimit: p.gas ? BigInt(p.gas) : undefined });
      const name = nameOf(p.data);
      const row = { name, hash: tx.hash, gasField: p.gas ? Number(BigInt(p.gas)) : null };
      if (name === "createAndFundDeal") row.dealId = IFACE.decodeFunctionData("createAndFundDeal", p.data)[0];
      sent.push(row);
      return tx.hash;
    }
    default:
      return provider.send(method, params);
  }
};

const startQie = await provider.getBalance(wallet.address);
const browser = await puppeteer.launch({ executablePath: CHROME_PATH, args: ["--no-sandbox"], headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.exposeFunction("__rpc", async (method, params) => {
    try { return { result: await handler(method, params) }; }
    catch (e) { return { error: { message: String(e.message).slice(0, 300), code: Number.isInteger(e.code) ? e.code : -32000 } }; }
  });
  await page.evaluateOnNewDocument(() => {
    window.__name = (f) => f;
    window.qie = { request: async ({ method, params }) => { const r = await window.__rpc(method, params || []); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result; } };
  });
  const clickText = (sel, text) => page.evaluate((s, t) => { const b = [...document.querySelectorAll(s)].find((x) => x.textContent.trim().startsWith(t)); if (!b) throw new Error("no " + t); b.click(); }, sel, text);
  const typeInto = async (label, value) => { await page.waitForFunction((l) => [...document.querySelectorAll("label")].some((x) => x.textContent.startsWith(l)), { timeout: 20000 }, label).catch(async () => { if (process.env.FAIL_SHOT) await page.screenshot({ path: process.env.FAIL_SHOT, fullPage: true }); throw new Error("no field " + label + " at " + page.url()); }); const h = await page.evaluateHandle((l) => [...document.querySelectorAll("label")].find((x) => x.textContent.startsWith(l)).querySelector("input"), label); const el = h.asElement(); await el.focus(); await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await el.type(value); };
  const body = () => page.evaluate(() => document.body.innerText);
  const waitText = (t, ms = 60000) => page.waitForFunction((x) => document.body.innerText.includes(x), { timeout: ms }, t);
  const alertText = () => page.evaluate(() => document.querySelector("[role=alert]")?.innerText ?? "");

  await page.goto(UI + "/app", { waitUntil: "networkidle0" });
  await clickText("button", "Connect wallet");
  await page.waitForSelector(".app-wallet-chip", { timeout: 20000 });
  await page.evaluate((label) => {
    const b = [...document.querySelectorAll('[aria-label="Choose network"] button')].find((x) => x.textContent.trim() === label);
    if (!b) throw new Error("no network button " + label);
    b.click();
  }, NETWORK === "mainnet" ? "Mainnet" : "Testnet");
  if (NETWORK === "mainnet") await waitText("Mainnet moves real QUSDC.");
  await clickText("a", "Transfers");
  await waitText("Create note key");

  if (NETWORK === "testnet" && qusdc < 20000000n) {
    const before = qusdc;
    await clickText("button", "Get 100 test QUSDC");
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline && (await token.balanceOf(wallet.address)) < before + 100000000n) await new Promise((r) => setTimeout(r, 4000));
    qusdc = await token.balanceOf(wallet.address);
    check("mint 100 test QUSDC from the page", qusdc >= before + 100000000n, (await alertText()) || "balance " + qusdc);
  }

  await clickText("button", "Create note key");
  await page.waitForSelector('button[aria-label="Copy note key"]', { timeout: 60000 });
  if (PREFLIGHT) {
    check("no test-QUSDC faucet on this network", NETWORK === "testnet" || !(await body()).includes("Get 100 test QUSDC"));
    throw new Error("PREFLIGHT_STOP");
  }
  await clickText("a", "2 Fund");
  await waitText("Create a confidential deal");
  await typeInto("Expires in (days)", DAYS);
  await typeInto("Amount (QUSDC)", DEAL);
  await clickText("button", "Fund the deal");
  await page.waitForFunction(() => document.querySelector("[role=alert]") || document.querySelector('ul[aria-label="Your notes"]'), { timeout: 900000 });
  let err = await alertText();
  check(`fund ${show(DEAL_U)} QUSDC (approve, create, grant)`, !err && (await body()).includes(`${show(DEAL_U)} QUSDC in deal`), err);

  if (FULL && !err) {
    await typeInto("Amount to send (QUSDC)", SPLIT);
    await typeInto("Recipient wallet", recipient.address);
    await typeInto("Recipient wallet or note key", recipient.signingKey.compressedPublicKey);
    await clickText("button", "Split and send");
    await page.waitForFunction(() => document.querySelector("[role=alert]") || document.querySelector('[data-testid="handoff-note"]'), { timeout: 900000 });
    err = await alertText();
    const handoffAmount = err ? "" : JSON.parse(await page.evaluate(() => document.querySelector('[data-testid="handoff-note"]').innerText)).amountBaseUnits;
    check(`split ${show(SPLIT_U)} QUSDC to a second note`, !err && handoffAmount === SPLIT_U.toString(), err || `handoff amount ${handoffAmount}`);
  }

  if (!err) {
    const before = await token.balanceOf(wallet.address);
    const notesBefore = await page.evaluate(() => document.querySelectorAll('ul[aria-label="Your notes"] > li').length);
    await page.evaluate(() => { const bs = [...document.querySelectorAll("button")].filter((x) => x.textContent.trim().startsWith("Withdraw to tokens")); bs[bs.length - 1].click(); });
    await page.waitForSelector(".proof-card", { timeout: 60000 }).then(() => check("proof card shows while the transfer runs", true), () => check("proof card shows while the transfer runs", false));
    if (process.env.PROVE_SHOT) await page.waitForSelector(".proof-card.is-proving", { timeout: 120000 }).then(async () => { await new Promise((r) => setTimeout(r, 4000)); await page.screenshot({ path: process.env.PROVE_SHOT }); }, () => {});
    await page.waitForFunction((n) => document.querySelector("[role=alert]") || document.querySelectorAll('ul[aria-label="Your notes"] > li').length < n || !document.querySelector('ul[aria-label="Your notes"]'), { timeout: 900000 }, notesBefore);
    err = await alertText();
    const gained = (await token.balanceOf(wallet.address)) - before;
    check(`withdraw ${show(WITHDRAW_U)} QUSDC to the wallet`, !err && gained === WITHDRAW_U, err || `gained ${gained}`);
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  if (e.message === "PREFLIGHT_STOP") console.log("preflight stopped before any funding step");
  else { console.log("ERROR", e.message); ok = false; }
} finally {
  await browser.close();
}

const endQie = await provider.getBalance(wallet.address);
const rows = [];
for (const s of sent) {
  const r = await provider.getTransactionReceipt(s.hash);
  rows.push({ ...s, gasUsed: r ? Number(r.gasUsed) : null, status: r ? r.status : null, block: r ? r.blockNumber : null, priceWei: r ? r.gasPrice.toString() : null });
}
const done = rows.filter((r) => r.status === 1);
if (done.length !== rows.length) ok = false;
const limitOf = (r) => BigInt(r.gasField ?? r.gasUsed);
const sumOf = (fn) => done.reduce((a, r) => a + fn(r), 0n);
const feeUsed = sumOf((r) => BigInt(r.gasUsed) * BigInt(r.priceWei));
const feeLimit = sumOf((r) => limitOf(r) * BigInt(r.priceWei));
const feeHalf = sumOf((r) => { const used = BigInt(r.gasUsed); const half = limitOf(r) / 2n; return (used > half ? used : half) * BigInt(r.priceWei); });
const spent = startQie - endQie;

for (const r of rows) console.log(`tx ${r.name.padEnd(36)} limit ${String(r.gasField ?? "none").padStart(8)}  gasUsed ${String(r.gasUsed).padStart(8)}  status ${r.status}  block ${r.block}  ${r.hash.slice(0, 12)}`);
console.log(`estimates seen ${stats.estimates}, failed by stub ${stats.estimateFailures}, wallet sends ${sent.length}`);
console.log(`QIE spent by the QA key: ${formatUnits(spent, 18)}`);
console.log(`billing candidates, QIE: gasUsed x price ${formatUnits(feeUsed, 18)}; max(gasUsed, limit/2) x price ${formatUnits(feeHalf, 18)}; limit x price ${formatUnits(feeLimit, 18)}`);
writeFileSync(OUT_FILE, JSON.stringify({ network: NETWORK, chainId: net.chainId, mode: MODE, full: FULL, deal: DEAL, split: FULL ? SPLIT : null, days: DAYS, key: wallet.address, token: uiToken, vault: net.vault, startQie: startQie.toString(), endQie: endQie.toString(), spentQie: spent.toString(), feeUsed: feeUsed.toString(), feeHalf: feeHalf.toString(), feeLimit: feeLimit.toString(), rows }, null, 2));
console.log("results written to", OUT_FILE);
console.log(ok ? "ALL PASS" : "SOME FAILED");
process.exit(ok ? 0 : 1);
