// Two-wallet QA for recipient claims on QIE Testnet (1983) or QIE Mainnet (1990), through the real UI in headless Chromium.
// NETWORK=mainnet sends no funds: the creator must already hold the deal amount in QUSDC, and both wallets need QIE.
// PREFLIGHT=1 runs the read-only checks and stops before any page opens or any send.
// The creator funds a deal, pastes only the recipient's note key, and sends. The recipient publishes its key and claims
// the note. The creator reloads twice: before the split (first note back) and after it (change note back).
// Every check reads this run's deal ID and mined transactions, so notes left by earlier runs cannot pass.
// A stub wallet signs with the two QA keys. Env: QA_KEY_FILE (creator), RECIPIENT_KEY_FILE (recipient), CHROME_PATH,
// UI_URL (the build under test), DEAL_QUSDC, SPLIT_QUSDC, DAYS, MODE (estimate-fail by default; baseline lets the wallet
// estimate gas), OUT_FILE. Key files are read here and never printed. The output holds addresses, hashes, and gas only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Contract, Interface, JsonRpcProvider, Wallet, formatUnits, getBytes, parseEther } from "../../api/node_modules/ethers/lib.esm/index.js";
import puppeteer from "puppeteer-core";

const need = (name) => {
  if (!process.env[name]) throw new Error(`set ${name} (see scripts/qa/README.md)`);
  return process.env[name];
};

const NETS = {
  testnet: { label: "Testnet", chainId: 1983, rpc: "https://rpc4testnet.qie.digital", vault: "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b" },
  mainnet: { label: "Mainnet", chainId: 1990, rpc: "https://rpc1mainnet.qie.digital/", vault: "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f" },
};
const NETWORK = process.env.NETWORK || "testnet";
const NET = NETS[NETWORK];
if (!NET) throw new Error("NETWORK must be testnet or mainnet");
const PREFLIGHT = process.env.PREFLIGHT === "1";
const UI = process.env.UI_URL || "http://127.0.0.1:4190";
const MODE = process.env.MODE || "estimate-fail";
const DEAL = process.env.DEAL_QUSDC || "0.01";
const SPLIT = process.env.SPLIT_QUSDC || "0.004";
const DAYS = process.env.DAYS || "3";
const CREATOR_KEY_FILE = need("QA_KEY_FILE");
const RECIPIENT_KEY_FILE = need("RECIPIENT_KEY_FILE");
const CHROME_PATH = need("CHROME_PATH");
const OUT_DIR = new URL("./out/", import.meta.url);
mkdirSync(OUT_DIR, { recursive: true });
const OUT_FILE = process.env.OUT_FILE || new URL(`./two-wallet-${Date.now()}.json`, OUT_DIR);
const outPath = typeof OUT_FILE === "string" ? OUT_FILE : OUT_FILE.pathname;

const toUnits = (s) => {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new Error("bad amount " + s);
  return BigInt(m[1]) * 1000000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
};
const DEAL_U = toUnits(DEAL);
const SPLIT_U = toUnits(SPLIT);
const CHANGE_U = DEAL_U - SPLIT_U;
const RESEND = process.env.RESEND_QUSDC || "0.001";
const RESEND_U = toUnits(RESEND);
if (RESEND_U <= 0n || RESEND_U >= CHANGE_U) throw new Error("resend must be above zero and below the change note");
if (SPLIT_U <= 0n || SPLIT_U >= DEAL_U) throw new Error("split must be above zero and below the deal amount");
const show = (u) => formatUnits(u, 6).replace(/\.?0+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The token and registry come from the UI config for this network, so the harness uses the same contracts as the page.
const netsSrc = readFileSync(new URL("../../ui/src/app/networks.ts", import.meta.url), "utf8");
const netBlock = netsSrc.split(new RegExp(`\\b${NETWORK}: \\{`))[1]?.split("}")[0] ?? "";
const TOKEN = /token:\s*"(0x[0-9a-fA-F]{40})"/.exec(netBlock)?.[1];
const REGISTRY = /noteKeyRegistry:\s*"(0x[0-9a-fA-F]{40})"/.exec(netBlock)?.[1];
const UI_VAULT = /vault:\s*"(0x[0-9a-fA-F]{40})"/.exec(netBlock)?.[1];
if (!TOKEN || !REGISTRY || UI_VAULT?.toLowerCase() !== NET.vault.toLowerCase()) throw new Error(`UI ${NETWORK} config does not match this harness`);

const provider = new JsonRpcProvider(NET.rpc, NET.chainId, { staticNetwork: true });
const readKey = (file) => readFileSync(file, "utf8").trim();
const creatorW = new Wallet(readKey(CREATOR_KEY_FILE), provider);
const recipientW = new Wallet(readKey(RECIPIENT_KEY_FILE), provider);
if (creatorW.address.toLowerCase() === recipientW.address.toLowerCase()) throw new Error("creator and recipient must be different wallets");

const token = new Contract(TOKEN, ["function balanceOf(address owner) view returns (uint256)"], provider);
const vault = new Contract(NET.vault, ["function settlementToken() view returns (address)"], provider);
const vaultAsCreator = new Contract(NET.vault, ["function revokeMandate(bytes32 dealId, address actor)"], creatorW);
const registry = new Contract(REGISTRY, ["function walletOf(bytes publicKey) view returns (address)"], provider);

const IFACE = new Interface([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
  "function createAndFundDeal(bytes32 dealId, bytes32 dealSalt, bytes32 dealRoot, uint256 totalAmount, uint64 expiresAt, bytes32[] commitments, uint8[] legThresholds)",
  "function grantMandate(bytes32 dealId, address actor, uint256 legMask, uint256 maxAmount, uint64 expiresAt)",
  "function approveTransfer(bytes32 dealId, uint8 legIndex, bytes32 transferDigest)",
  "function transferConfidentialNoteWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 inCommitment, bytes32 inNullifier, bytes32[2] outCommitments, bytes[2] encryptedNotes, bytes proof)",
  "function claimWithZKProof(bytes32 dealId, uint8 legIndex, bytes32 commitment, bytes32 nullifier, address stealthAddress, uint256 amount, bytes proof, bytes32[] publicInputs)",
  "function revokeMandate(bytes32 dealId, address actor)",
]);
const NAMES = Object.fromEntries(
  ["approve", "mint", "createAndFundDeal", "grantMandate", "approveTransfer", "transferConfidentialNoteWithZKProof", "claimWithZKProof", "revokeMandate"].map((n) => [IFACE.getFunction(n).selector, n])
);
const nameOf = (p) => (p.to && p.to.toLowerCase() === REGISTRY.toLowerCase() ? "publish" : NAMES[(p.data || "0x").slice(0, 10)] ?? "other");

const pages = [];

/** The stub wallet for one account: signs with its key and sends through it. Every sent transaction is recorded. */
function makeHandler(wallet, sent) {
  return async (method, params) => {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [wallet.address];
      case "personal_sign":
        return wallet.signMessage(getBytes(params[0]));
      case "eth_signTypedData_v4": {
        const typed = JSON.parse(params[1]);
        const types = { ...typed.types };
        delete types.EIP712Domain;
        return wallet.signTypedData(typed.domain, types, typed.message);
      }
      case "wallet_switchEthereumChain":
        if (String(params[0]?.chainId).toLowerCase() === "0x" + NET.chainId.toString(16)) return null;
        throw Object.assign(new Error("Unrecognized chain ID"), { code: 4902 });
      case "eth_estimateGas":
        if (MODE !== "baseline" && params[0]?.data && params[0].data !== "0x") {
          throw Object.assign(new Error("internal error"), { code: -32603 });
        }
        return provider.send(method, params);
      case "eth_sendTransaction": {
        const p = params[0];
        const tx = await wallet.sendTransaction({
          to: p.to,
          data: p.data,
          value: p.value ? BigInt(p.value) : undefined,
          gasLimit: p.gas ? BigInt(p.gas) : undefined,
        });
        const row = { name: nameOf(p), hash: tx.hash, gasField: p.gas ? Number(BigInt(p.gas)) : null };
        if (row.name === "createAndFundDeal") row.dealId = IFACE.decodeFunctionData("createAndFundDeal", p.data)[0];
        sent.push(row);
        return tx.hash;
      }
      default:
        return provider.send(method, params);
    }
  };
}

async function openPage(browser, wallet, sent, who) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const entry = { who, page, pageErrors: [], consoleErrors: [] };
  pages.push(entry);
  page.on("pageerror", (e) => entry.pageErrors.push(String(e).slice(0, 240)));
  page.on("console", (m) => {
    if (m.type() === "error") entry.consoleErrors.push(m.text().slice(0, 240));
  });
  const handler = makeHandler(wallet, sent);
  await page.exposeFunction("__rpc", async (method, params) => {
    try {
      return { result: await handler(method, params) };
    } catch (e) {
      return { error: { message: String(e.message).slice(0, 300), code: Number.isInteger(e.code) ? e.code : -32000 } };
    }
  });
  await page.evaluateOnNewDocument(() => {
    window.__name = (f) => f;
    window.qie = {
      request: async ({ method, params }) => {
        const r = await window.__rpc(method, params || []);
        if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
        return r.result;
      },
    };
  });
  return page;
}

const bodyText = (page) => page.evaluate(() => document.body.innerText);
const alertText = (page) => page.evaluate(() => document.querySelector('[role="alert"]')?.innerText ?? "");
const noteKeyOnPage = (page) =>
  page.evaluate(
    () => [...document.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).find((t) => /^0x0[23][0-9a-fA-F]{64}$/.test(t)) ?? ""
  );

async function openTransfers(page) {
  await page.goto(`${UI}/app`, { waitUntil: "load" });
  await page.waitForFunction(
    () => document.querySelector(".app-wallet-chip") !== null || [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Connect wallet"),
    { timeout: 60000, polling: 500 }
  );
  const connected = await page.evaluate(() => document.querySelector(".app-wallet-chip") !== null);
  if (!connected) {
    await clickButton(page, "Connect wallet");
    await page.waitForSelector(".app-wallet-chip", { timeout: 60000 });
  }
  await page.evaluate((label) => {
    const b = [...document.querySelectorAll('[aria-label="Choose network"] button')].find((x) => x.textContent.trim() === label);
    if (!b) throw new Error(`no ${label} button`);
    b.click();
  }, NET.label);
  if (NETWORK === "mainnet") await page.waitForFunction(() => document.body.innerText.includes("Mainnet moves real QUSDC."), { timeout: 60000, polling: 500 });
  await page.evaluate(() => {
    const a = [...document.querySelectorAll("a")].find((x) => x.textContent.trim() === "Transfers");
    if (!a) throw new Error("no Transfers link");
    a.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("Confidential transfers"), { timeout: 60000, polling: 500 });
  // The page is split into tabs; /all renders every section, which the steps below expect.
  await page.evaluate(() => {
    window.history.pushState({}, "", "/app/transfers/all");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.waitForFunction(() => document.body.innerText.includes("Fund the deal") || [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Fund the deal"), { timeout: 60000, polling: 500 });
}

/** After a reload the device vault may restore the note key, so the Create note key button can be absent. */
async function ensureKey(page) {
  await page.waitForFunction(
    () => document.body.innerText.includes("and your note key is") || [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Create note key" && !b.disabled),
    { timeout: 120000, polling: 500 }
  );
  if (!(await page.evaluate(() => document.body.innerText.includes("and your note key is")))) await clickButton(page, "Create note key");
}

/** Clicks an enabled button by its exact text, inside the given selector when one is passed. */
async function clickButton(page, text, within = "body") {
  await page.waitForFunction(
    (t, scope) => {
      const root = document.querySelector(scope) ?? document;
      return [...root.querySelectorAll("button")].some((b) => b.textContent.trim() === t && !b.disabled);
    },
    { timeout: 300000, polling: 500 },
    text,
    within
  );
  await page.evaluate(
    (t, scope) => {
      const root = document.querySelector(scope) ?? document;
      [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === t && !b.disabled).click();
    },
    text,
    within
  );
}

/** The row of one note on a list, found by its deal ID. Each note row shows its deal ID in a title attribute. */
const noteRow = (list, dealId) => `${list} li:has([title="${dealId}"])`;

/** Clicks Claim on this deal's row in Notes for you. Amounts repeat across runs, so the deal ID picks the row. */
async function clickClaimFor(page, dealId) {
  const scope = noteRow('ul[aria-label="Notes for you"]', dealId);
  const hasClaim = (s) => [...document.querySelectorAll(s)].some((li) => [...li.querySelectorAll("button")].some((b) => b.textContent.trim() === "Claim" && !b.disabled));
  await page.waitForFunction(hasClaim, { timeout: 300000, polling: 1000 }, scope);
  await page.evaluate((s) => {
    const li = [...document.querySelectorAll(s)].find((x) => [...x.querySelectorAll("button")].some((b) => b.textContent.trim() === "Claim" && !b.disabled));
    [...li.querySelectorAll("button")].find((b) => b.textContent.trim() === "Claim" && !b.disabled).click();
  }, scope);
}

/** Waits until the wallet has sent `count` transactions with this name and each one is mined. Returns those rows. */
async function minedRows(page, sent, name, count, timeout) {
  let rows = [];
  await until(
    `${count} ${name} mined`,
    async () => {
      rows = sent.filter((r) => r.name === name).slice(0, count);
      if (rows.length < count) return false;
      const receipts = await Promise.all(rows.map((r) => provider.getTransactionReceipt(r.hash)));
      return receipts.every((rc) => rc !== null);
    },
    timeout,
    page
  );
  return rows;
}

/** Waits until this deal's row in Your notes shows the amount, or an alert appears. Returns whether it shows, and the alert. */
async function noteShows(page, dealId, amountText, timeout) {
  const scope = noteRow('ul[aria-label="Your notes"]', dealId);
  await page.waitForFunction(
    (s, t) => [...document.querySelectorAll(s)].some((li) => li.innerText.includes(`${t} QUSDC in deal`)) || document.querySelector('[role="alert"]') !== null,
    { timeout, polling: 500 },
    scope,
    amountText
  );
  const alert = await alertText(page);
  const ok = await page.evaluate((s, t) => [...document.querySelectorAll(s)].some((li) => li.innerText.includes(`${t} QUSDC in deal`)), scope, amountText);
  return { ok: ok && !alert, alert };
}

/** Types a value into the input of the label that starts with labelStart. An empty value clears the field. */
async function fill(page, labelStart, value, within = "body") {
  const handle = await page.evaluateHandle(
    (prefix, scope) => {
      // Several panels can match the scope on the all-sections route; use the first one that holds the label.
      const roots = [...document.querySelectorAll(scope)];
      const root = roots.find((r) => [...r.querySelectorAll("label")].some((l) => l.textContent.trim().startsWith(prefix))) ?? document;
      const label = [...root.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(prefix));
      const input = label?.querySelector("input");
      if (!input) throw new Error("no input labelled " + prefix);
      return input;
    },
    labelStart,
    within
  );
  const el = handle.asElement();
  await el.focus();
  await el.evaluate((node) => node.select());
  await page.keyboard.press("Backspace");
  if (value) await el.type(value);
}

/** Waits until the page shows the text (checked after the wait) or an alert. Returns whether the text is there and the alert text. */
async function outcome(page, text, timeout) {
  await page.waitForFunction(
    (t) => document.body.innerText.includes(t) || document.querySelector('[role="alert"]') !== null,
    { timeout, polling: 500 },
    text
  );
  const alert = await alertText(page);
  const ok = (await bodyText(page)).includes(text) && !alert;
  return { ok, alert };
}


const BUSY_TEXT = ["in your wallet", "Making the proof", "Encrypting the new notes", "Checking the chain for notes", "Looking up the wallet", "Checking the published note key"];
async function waitIdle(page) {
  await page.waitForFunction((busy) => !busy.some((t) => document.body.innerText.includes(t)), { timeout: 600000, polling: 500 }, BUSY_TEXT);
}

async function until(label, check, timeout, page) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    const alert = await alertText(page);
    if (alert) throw new Error(`${label}: ${alert}`);
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(3000);
  }
}

const results = [];
const record = (name, pass, detail = "") => {
  const ok = Boolean(pass);
  results.push({ name, pass: ok, detail: ok ? "" : String(detail).slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " :: " + String(detail).slice(0, 300)}`);
  return ok;
};
const withCause = (e) => [e?.message ?? String(e), e?.cause ? "cause: " + (e.cause?.message ?? e.cause) : ""].filter(Boolean).join(" ");
const must = (name, pass, detail = "") => {
  if (!record(name, pass, detail)) throw new Error(`stopped at: ${name}`);
};

const creatorSent = [];
const recipientSent = [];
const started = new Date().toISOString();
const balances = {};
let fatal = null;
let revoke = null;
// protocolTimeout: the VM swaps under the proof, so a page can take minutes to answer one call.
const browser = await puppeteer.launch({ executablePath: CHROME_PATH, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true, protocolTimeout: 900000 });
try {
  const liveChain = Number(BigInt(await provider.send("eth_chainId", [])));
  must(`RPC reports chain ${NET.chainId}`, liveChain === NET.chainId, liveChain);
  must("vault settlement token matches the UI config", (await vault.settlementToken()).toLowerCase() === TOKEN.toLowerCase());
  must("note key registry has contract code", (await provider.getCode(REGISTRY)).length > 2);
  const creatorQie = await provider.getBalance(creatorW.address);
  must("creator wallet has test QIE for gas", creatorQie >= parseEther("0.002"), formatUnits(creatorQie, 18));
  const creatorQusdcNow = await token.balanceOf(creatorW.address);
  balances.creatorQusdcStart = creatorQusdcNow.toString();
  if (NETWORK === "mainnet") {
    // Mainnet has no faucet, and this harness sends no funds. The QA wallets are funded before the run.
    must("creator holds the deal amount in QUSDC before the run", creatorQusdcNow >= DEAL_U, show(creatorQusdcNow));
    const recipientQieNow = await provider.getBalance(recipientW.address);
    must("recipient wallet has QIE for gas before the run", recipientQieNow >= parseEther("0.002"), formatUnits(recipientQieNow, 18));
  } else if ((await provider.getBalance(recipientW.address)) < parseEther("0.001")) {
    const fund = await creatorW.sendTransaction({ to: recipientW.address, value: parseEther("0.002") });
    must("recipient wallet funded with 0.002 test QIE for gas", (await fund.wait()).status === 1);
  }
  balances.recipientQusdcStart = (await token.balanceOf(recipientW.address)).toString();
  if (PREFLIGHT) throw new Error("PREFLIGHT stop: read-only checks passed, nothing sent");

  // 1. The recipient creates its note key and publishes it. The registry then maps the key to this wallet.
  const RP = await openPage(browser, recipientW, recipientSent, "recipient");
  await openTransfers(RP);
  await clickButton(RP, "Create note key");
  await RP.waitForFunction(() => document.body.innerText.includes("and your note key is"), { timeout: 180000, polling: 500 });
  const recipientKey = await noteKeyOnPage(RP);
  must("recipient note key is shown on the page", /^0x0[23][0-9a-fA-F]{64}$/.test(recipientKey));
  await clickButton(RP, "Publish note key");
  // A wallet that published an older (v1) key sees a confirm before the new key replaces it.
  await RP.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Publish new key") || document.body.innerText.includes("Published. Senders can now find this wallet"), { timeout: 20000, polling: 300 }).catch(() => {});
  if (await RP.evaluate(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Publish new key"))) await clickButton(RP, "Publish new key");
  const published = await outcome(RP, "Published. Senders can now find this wallet", 300000);
  must("recipient publishes the note key", published.ok, published.alert);
  const mapped = await registry.walletOf(recipientKey);
  must("registry maps the note key to the recipient wallet", mapped.toLowerCase() === recipientW.address.toLowerCase(), mapped);

  // 2. The creator funds a deal, then reloads. The first note must come back before any split.
  const C = await openPage(browser, creatorW, creatorSent, "creator");
  await openTransfers(C);
  await clickButton(C, "Create note key");
  await C.waitForFunction(() => document.body.innerText.includes("and your note key is"), { timeout: 180000, polling: 500 });
  const creatorQusdc = await token.balanceOf(creatorW.address);
  if (creatorQusdc < DEAL_U) {
    await clickButton(C, "Get 100 test QUSDC");
    await until("test QUSDC from the faucet", async () => (await token.balanceOf(creatorW.address)) >= creatorQusdc + 100000000n, 300000, C);
  }
  await fill(C, "Amount (QUSDC)", DEAL, ".app-form");
  await fill(C, "Expires in (days)", DAYS, ".app-form");
  await clickButton(C, "Fund the deal");
  await minedRows(C, creatorSent, "createAndFundDeal", 1, 900000);
  const dealId = creatorSent.find((r) => r.name === "createAndFundDeal")?.dealId ?? "";
  must("funding transaction names the deal", /^0x[0-9a-fA-F]{64}$/.test(dealId), dealId);
  const funded = await noteShows(C, dealId, show(DEAL_U), 300000);
  must("creator funds the deal and sees the first note", funded.ok, funded.alert);
  await openTransfers(C);
  await ensureKey(C);
  const recovered = await noteShows(C, dealId, show(DEAL_U), 300000);
  must("creator recovers the first note after a reload, before any split", recovered.ok, recovered.alert);

  // 3. The creator pastes only the recipient's note key, sees the wallet, and sends part of the note. Every step is scoped
  // to this deal's row, and the split counts only once its transaction is mined.
  const CARD = 'ul[aria-label="Your notes"]';
  const ROW = noteRow(CARD, dealId);
  await fill(C, "Recipient wallet or note key", recipientKey, ROW);
  await C.waitForFunction(
    (s, addr) => [...document.querySelectorAll(s)].some((li) => li.innerText.toLowerCase().includes(addr)) || document.querySelector('[role="alert"]') !== null,
    { timeout: 120000, polling: 500 },
    ROW,
    recipientW.address.toLowerCase()
  );
  const lookupAlert = await alertText(C);
  const rowText = await C.evaluate((s) => [...document.querySelectorAll(s)].map((li) => li.innerText).join("\n"), ROW);
  must("sender sees the wallet published for the key, from the key alone", !lookupAlert && rowText.toLowerCase().includes(recipientW.address.toLowerCase()), lookupAlert);
  must("registry mode asks for a note key, not a card", !rowText.includes("Recipient card"));
  await waitIdle(C);
  await fill(C, "Amount to send (QUSDC)", SPLIT, ROW);
  await clickButton(C, "Confirm and send", ROW);
  const [splitRow] = await minedRows(C, creatorSent, "transferConfidentialNoteWithZKProof", 1, 900000);
  must("split transaction is mined", (await provider.getTransactionReceipt(splitRow.hash))?.status === 1, splitRow.hash);
  const sentOut = await noteShows(C, dealId, show(CHANGE_U), 300000);
  must("split leaves the change note on this deal", sentOut.ok, sentOut.alert);

  // 4. The recipient reloads, connects, and claims this deal's note. The claim must spend the note the split created.
  await openTransfers(RP);
  await ensureKey(RP);
  await RP.waitForFunction(
    (s) => [...document.querySelectorAll(s)].some((li) => [...li.querySelectorAll("button")].some((b) => b.textContent.trim() === "Claim")),
    { timeout: 300000, polling: 1000 },
    noteRow('ul[aria-label="Notes for you"]', dealId)
  );
  const recipientBefore = await token.balanceOf(recipientW.address);
  await clickClaimFor(RP, dealId);
  await until("claim pays the recipient", async () => (await token.balanceOf(recipientW.address)) >= recipientBefore + SPLIT_U, 900000, RP);
  const recipientAfter = await token.balanceOf(recipientW.address);
  must("recipient receives the claimed amount", recipientAfter - recipientBefore === SPLIT_U, formatUnits(recipientAfter - recipientBefore, 6));
  const [claimRow] = await minedRows(RP, recipientSent, "claimWithZKProof", 1, 120000);
  const claimed = IFACE.decodeFunctionData("claimWithZKProof", (await provider.getTransaction(claimRow.hash)).data);
  const split = IFACE.decodeFunctionData("transferConfidentialNoteWithZKProof", (await provider.getTransaction(splitRow.hash)).data);
  must("claim is for this deal", claimed[0] === dealId, claimed[0]);
  must("claim spends the recipient note that this split created", claimed[2] === split[4][0], claimed[2]);
  must("claim amount is the split amount", claimed[5] === SPLIT_U, String(claimed[5]));
  await RP.close(); // frees the recipient page before the creator's second proof

  // 5. The creator reloads and the change note comes back from the chain.
  await openTransfers(C);
  await ensureKey(C);
  const change = await noteShows(C, dealId, show(CHANGE_U), 300000);
  must("creator recovers the change note after a reload", change.ok, change.alert);

  // 5b. The reloaded change note can be sent again. Its row is this deal's row, so the send form belongs to that note.
  try {
    await fill(C, "Recipient wallet or note key", recipientKey, ROW);
    await C.waitForFunction(
      (s, addr) => [...document.querySelectorAll(s)].some((li) => li.innerText.toLowerCase().includes(addr)) || document.querySelector('[role="alert"]') !== null,
      { timeout: 120000, polling: 500 },
      ROW,
      recipientW.address.toLowerCase()
    );
    await waitIdle(C);
    await fill(C, "Amount to send (QUSDC)", RESEND, ROW);
    await clickButton(C, "Confirm and send", ROW);
    const [, resendRow] = await minedRows(C, creatorSent, "transferConfidentialNoteWithZKProof", 2, 600000);
    const resendMined = (await provider.getTransactionReceipt(resendRow.hash))?.status === 1;
    const resent = await noteShows(C, dealId, show(CHANGE_U - RESEND_U), 300000);
    record("creator sends the reloaded change note again", resendMined && resent.ok, resendMined ? resent.alert : "resend transaction was not mined with status 1");
  } catch (e) {
    record("creator sends the reloaded change note again", false, withCause(e));
  }

  // 6. Refusals: a key nobody published, and a card typed into the key field.
  try {
    const unknownKey = Wallet.createRandom().signingKey.compressedPublicKey;
    await fill(C, "Recipient wallet or note key", unknownKey, ROW);
    await C.waitForFunction(
      () => document.body.innerText.includes("No wallet is published for this key") || document.querySelector('[role="alert"]') !== null,
      { timeout: 120000, polling: 500 }
    );
    record("a key nobody published is refused", (await bodyText(C)).includes("No wallet is published for this key"), await alertText(C));
    await fill(C, "Recipient wallet or note key", `charta-card-v1:${recipientW.address}:${recipientKey}`, ROW);
    await C.waitForFunction(() => document.querySelector('[role="alert"]') !== null, { timeout: 60000, polling: 500 });
    record("a card is refused in the key field", !(await bodyText(C)).includes("Confirm and send"), await alertText(C));
    await fill(C, "Recipient wallet or note key", "", ROW);
  } catch (e) {
    record("refusals ran on the creator page", false, withCause(e));
  }

  // 7. Revoke gas, measured with a direct call from the creator wallet after the claim.
  try {
    const estimate = await vaultAsCreator.revokeMandate.estimateGas(dealId, recipientW.address);
    const tx = await vaultAsCreator.revokeMandate(dealId, recipientW.address);
    const rc = await tx.wait();
    revoke = { estimate: Number(estimate), gasUsed: Number(rc.gasUsed), status: rc.status, hash: rc.hash };
    record("revoke the recipient mandate (gas measurement)", rc.status === 1, rc.hash);
  } catch (e) {
    revoke = { error: String(e.shortMessage ?? e.message).slice(0, 200) };
    record("revoke the recipient mandate (gas measurement)", false, revoke.error);
  }
} catch (e) {
  fatal = withCause(e).slice(0, 400);
  console.log("STOPPED", fatal);
} finally {
  await browser.close();
}

if (PREFLIGHT && fatal?.startsWith("PREFLIGHT stop")) {
  console.log("PREFLIGHT passed. No pages were opened after the checks and nothing was sent.");
  process.exit(0);
}
const rows = [];
for (const [who, list] of [["creator", creatorSent], ["recipient", recipientSent]]) {
  for (const r of list) {
    const rc = await provider.getTransactionReceipt(r.hash);
    rows.push({ who, name: r.name, hash: r.hash, gasLimit: r.gasField, gasUsed: rc ? Number(rc.gasUsed) : null, status: rc ? rc.status : null, block: rc ? rc.blockNumber : null });
  }
}
for (const r of rows) {
  console.log(`${r.who.padEnd(9)} ${r.name.padEnd(36)} limit ${String(r.gasLimit ?? "wallet").padStart(8)} used ${String(r.gasUsed).padStart(8)} status ${r.status} block ${r.block}`);
}
balances.creatorQusdcEnd = (await token.balanceOf(creatorW.address)).toString();
balances.recipientQusdcEnd = (await token.balanceOf(recipientW.address)).toString();
const passed = !fatal && results.length > 0 && results.every((r) => r.pass);
const report = {
  started,
  finished: new Date().toISOString(),
  mode: MODE,
  ui: UI,
  network: NETWORK,
  chainId: NET.chainId,
  vault: NET.vault,
  registry: REGISTRY,
  token: TOKEN,
  creator: creatorW.address,
  recipient: recipientW.address,
  deal: DEAL,
  dealId: creatorSent.find((r) => r.name === "createAndFundDeal")?.dealId ?? null,
  split: SPLIT,
  change: show(CHANGE_U),
  days: DAYS,
  fatal,
  passed,
  results,
  revoke,
  balances,
  txs: rows,
  pages: pages.map((p) => ({ who: p.who, pageErrors: p.pageErrors, consoleErrors: p.consoleErrors })),
};
writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
console.log("report written to", outPath);
console.log(passed ? "ALL PASS" : "SOME FAILED");
process.exit(passed ? 0 : 1);
