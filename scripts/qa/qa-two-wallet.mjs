// Two-wallet QA for recipient claims on QIE Testnet (1983), through the real UI in headless Chromium.
// The creator funds a deal, pastes only the recipient's note key, and sends. The recipient publishes its key and claims
// the note. The creator reloads twice: before the split (first note back) and after it (change note back).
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

const NET = { chainId: 1983, rpc: "https://rpc4testnet.qie.digital", vault: "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b" };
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

// The testnet token and registry come from the UI config, so the harness uses the same contracts as the page.
const netsSrc = readFileSync(new URL("../../ui/src/app/networks.ts", import.meta.url), "utf8");
const testnetBlock = netsSrc.split(/\btestnet: \{/)[1]?.split("}")[0] ?? "";
const TOKEN = /token:\s*"(0x[0-9a-fA-F]{40})"/.exec(testnetBlock)?.[1];
const REGISTRY = /noteKeyRegistry:\s*"(0x[0-9a-fA-F]{40})"/.exec(testnetBlock)?.[1];
const UI_VAULT = /vault:\s*"(0x[0-9a-fA-F]{40})"/.exec(testnetBlock)?.[1];
if (!TOKEN || !REGISTRY || UI_VAULT?.toLowerCase() !== NET.vault.toLowerCase()) throw new Error("UI testnet config does not match this harness");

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
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('[aria-label="Choose network"] button')].find((x) => x.textContent.trim() === "Testnet");
    if (!b) throw new Error("no Testnet button");
    b.click();
  });
  await page.evaluate(() => {
    const a = [...document.querySelectorAll("a")].find((x) => x.textContent.trim() === "Transfers");
    if (!a) throw new Error("no Transfers link");
    a.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("Confidential transfers"), { timeout: 60000, polling: 500 });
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

/** Clicks Claim on the Notes for you row that shows this amount, so an older claimable note is not claimed by mistake. */
async function clickClaimFor(page, amountText) {
  const hasClaim = (t) =>
    Boolean([...document.querySelectorAll('ul[aria-label="Notes for you"] li')].find((li) => li.innerText.includes(t) && [...li.querySelectorAll("button")].some((b) => b.textContent.trim() === "Claim" && !b.disabled)));
  await page.waitForFunction(hasClaim, { timeout: 300000, polling: 1000 }, amountText);
  await page.evaluate((t) => {
    const li = [...document.querySelectorAll('ul[aria-label="Notes for you"] li')].find((x) => x.innerText.includes(t));
    [...li.querySelectorAll("button")].find((b) => b.textContent.trim() === "Claim" && !b.disabled).click();
  }, amountText);
}

/** Types a value into the input of the label that starts with labelStart. An empty value clears the field. */
async function fill(page, labelStart, value, within = "body") {
  const handle = await page.evaluateHandle(
    (prefix, scope) => {
      const root = document.querySelector(scope) ?? document;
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

/** Like outcome(), but samples the busy steps every 15 seconds, so a stall shows the step the page reached. */
async function sampledOutcome(page, text, timeout) {
  const samples = [];
  const started = Date.now();
  let body = "";
  for (;;) {
    body = await bodyText(page);
    const alert = await alertText(page);
    samples.push({ at: Math.round((Date.now() - started) / 1000), busy: BUSY_TEXT.filter((t) => body.includes(t)), alert: alert || null });
    if (body.includes(text) || alert || Date.now() - started >= timeout) break;
    await sleep(15000);
  }
  const alert = await alertText(page);
  return { ok: body.includes(text) && !alert, alert, samples, tail: body.replace(/\s+/g, " ").slice(-400) };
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
  must("RPC reports chain 1983", liveChain === NET.chainId, liveChain);
  must("vault settlement token matches the UI config", (await vault.settlementToken()).toLowerCase() === TOKEN.toLowerCase());
  must("note key registry has contract code", (await provider.getCode(REGISTRY)).length > 2);
  const creatorQie = await provider.getBalance(creatorW.address);
  must("creator wallet has test QIE for gas", creatorQie >= parseEther("0.002"), formatUnits(creatorQie, 18));
  balances.creatorQusdcStart = (await token.balanceOf(creatorW.address)).toString();
  if ((await provider.getBalance(recipientW.address)) < parseEther("0.001")) {
    const fund = await creatorW.sendTransaction({ to: recipientW.address, value: parseEther("0.002") });
    must("recipient wallet funded with 0.002 test QIE for gas", (await fund.wait()).status === 1);
  }
  balances.recipientQusdcStart = (await token.balanceOf(recipientW.address)).toString();

  // 1. The recipient creates its note key and publishes it. The registry then maps the key to this wallet.
  const RP = await openPage(browser, recipientW, recipientSent, "recipient");
  await openTransfers(RP);
  await clickButton(RP, "Create note key");
  await RP.waitForFunction(() => document.body.innerText.includes("Share this note key"), { timeout: 180000, polling: 500 });
  const recipientKey = await noteKeyOnPage(RP);
  must("recipient note key is shown on the page", /^0x0[23][0-9a-fA-F]{64}$/.test(recipientKey));
  await clickButton(RP, "Publish note key");
  const published = await outcome(RP, "Published. Senders can now find this wallet", 300000);
  must("recipient publishes the note key", published.ok, published.alert);
  const mapped = await registry.walletOf(recipientKey);
  must("registry maps the note key to the recipient wallet", mapped.toLowerCase() === recipientW.address.toLowerCase(), mapped);

  // 2. The creator funds a deal, then reloads. The first note must come back before any split.
  const C = await openPage(browser, creatorW, creatorSent, "creator");
  await openTransfers(C);
  await clickButton(C, "Create note key");
  await C.waitForFunction(() => document.body.innerText.includes("Share this note key"), { timeout: 180000, polling: 500 });
  const creatorQusdc = await token.balanceOf(creatorW.address);
  if (creatorQusdc < DEAL_U) {
    await clickButton(C, "Get 100 test QUSDC");
    await until("test QUSDC from the faucet", async () => (await token.balanceOf(creatorW.address)) >= creatorQusdc + 100000000n, 300000, C);
  }
  await fill(C, "Amount (QUSDC)", DEAL, ".app-form");
  await fill(C, "Expires in (days)", DAYS, ".app-form");
  await clickButton(C, "Fund the deal");
  const funded = await outcome(C, `${show(DEAL_U)} QUSDC in deal`, 900000);
  must("creator funds the deal and sees the first note", funded.ok, funded.alert);
  const dealId = creatorSent.find((r) => r.name === "createAndFundDeal")?.dealId ?? "";
  must("funding transaction names the deal", /^0x[0-9a-fA-F]{64}$/.test(dealId), dealId);
  await openTransfers(C);
  await clickButton(C, "Create note key");
  const recovered = await outcome(C, `${show(DEAL_U)} QUSDC in deal`, 300000);
  must("creator recovers the first note after a reload, before any split", recovered.ok, recovered.alert);

  // 3. The creator pastes only the recipient's note key, sees the wallet, and sends part of the note.
  const CARD = 'ul[aria-label="Your notes"]';
  await fill(C, "Recipient note key", recipientKey, CARD);
  await C.waitForFunction(
    (addr) => document.body.innerText.toLowerCase().includes(addr) || document.querySelector('[role="alert"]') !== null,
    { timeout: 120000, polling: 500 },
    recipientW.address.toLowerCase()
  );
  const lookupAlert = await alertText(C);
  const lookupBody = await bodyText(C);
  must("sender sees the wallet published for the key, from the key alone", !lookupAlert && lookupBody.toLowerCase().includes(recipientW.address.toLowerCase()), lookupAlert);
  must("registry mode asks for a note key, not a card", !lookupBody.includes("Recipient card"));
  await waitIdle(C);
  await fill(C, "Amount to send (QUSDC)", SPLIT, CARD);
  await clickButton(C, "Confirm and send", CARD);
  const sentOut = await outcome(C, `${show(CHANGE_U)} QUSDC in deal`, 900000);
  must("split sends the amount and leaves the change note", sentOut.ok, sentOut.alert);

  // 4. The recipient reloads, connects, and claims the note.
  await openTransfers(RP);
  await clickButton(RP, "Create note key");
  await RP.waitForFunction(
    () => {
      const ul = document.querySelector('ul[aria-label="Notes for you"]');
      return Boolean(ul && [...ul.querySelectorAll("button")].some((b) => b.textContent.trim() === "Claim"));
    },
    { timeout: 300000, polling: 1000 }
  );
  const recipientBefore = await token.balanceOf(recipientW.address);
  await clickClaimFor(RP, `${show(SPLIT_U)} QUSDC`);
  await until("claim pays the recipient", async () => (await token.balanceOf(recipientW.address)) >= recipientBefore + SPLIT_U, 900000, RP);
  const recipientAfter = await token.balanceOf(recipientW.address);
  must("recipient receives the claimed amount", recipientAfter - recipientBefore === SPLIT_U, formatUnits(recipientAfter - recipientBefore, 6));
  await RP.close(); // frees the recipient page before the creator's second proof

  // 5. The creator reloads and the change note comes back from the chain.
  await openTransfers(C);
  await clickButton(C, "Create note key");
  const change = await outcome(C, `${show(CHANGE_U)} QUSDC in deal`, 300000);
  must("creator recovers the change note after a reload", change.ok, change.alert);

  // 5b. The reloaded change note can be sent again. It is in Your notes, so the send form is there.
  try {
    await fill(C, "Recipient note key", recipientKey, CARD);
    await C.waitForFunction(
      (addr) => document.body.innerText.toLowerCase().includes(addr) || document.querySelector('[role="alert"]') !== null,
      { timeout: 120000, polling: 500 },
      recipientW.address.toLowerCase()
    );
    await waitIdle(C);
    await fill(C, "Amount to send (QUSDC)", RESEND, CARD);
    await clickButton(C, "Confirm and send", CARD);
    const resent = await sampledOutcome(C, `${show(CHANGE_U - RESEND_U)} QUSDC in deal`, 300000);
    record("creator sends the reloaded change note again", resent.ok, resent.ok ? null : resent.alert || JSON.stringify({ samples: resent.samples, tail: resent.tail }));
  } catch (e) {
    record("creator sends the reloaded change note again", false, withCause(e));
  }

  // 6. Refusals: a key nobody published, and a card typed into the key field.
  try {
    const unknownKey = Wallet.createRandom().signingKey.compressedPublicKey;
    await fill(C, "Recipient note key", unknownKey, CARD);
    await C.waitForFunction(
      () => document.body.innerText.includes("No wallet is published for this key") || document.querySelector('[role="alert"]') !== null,
      { timeout: 120000, polling: 500 }
    );
    record("a key nobody published is refused", (await bodyText(C)).includes("No wallet is published for this key"), await alertText(C));
    await fill(C, "Recipient note key", `charta-card-v1:${recipientW.address}:${recipientKey}`, CARD);
    await C.waitForFunction(() => document.querySelector('[role="alert"]') !== null, { timeout: 60000, polling: 500 });
    record("a card is refused in the key field", !(await bodyText(C)).includes("Confirm and send"), await alertText(C));
    await fill(C, "Recipient note key", "", CARD);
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
  chainId: NET.chainId,
  vault: NET.vault,
  registry: REGISTRY,
  token: TOKEN,
  creator: creatorW.address,
  recipient: recipientW.address,
  deal: DEAL,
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
