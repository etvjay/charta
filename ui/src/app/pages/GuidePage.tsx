import { Link } from "react-router-dom";

export function GuidePage() {
  return (
    <section className="app-guide">
      <h1>Guide</h1>
      <p className="app-note">How to use Charta for deals, businesses and confidential transfers. Start on Testnet, where test tokens are free. Mainnet moves real QUSDC.</p>

      <nav aria-label="Guide sections" className="guide-toc">
        <a href="#start">Before you start</a>
        <a href="#deals">Deals</a>
        <a href="#business">Businesses</a>
        <a href="#transfers">Confidential transfers</a>
        <a href="#privacy">What stays private</a>
      </nav>

      <div className="app-panel" id="start">
        <h2>Before you start</h2>
        <ol className="guide-steps">
          <li>Install a wallet that supports QIE, such as QIE Wallet, Keplr, Bitget or OKX, then choose <strong>Connect wallet</strong>. Your wallet is your login. Charta never asks for your seed phrase.</li>
          <li>Pick <strong>Testnet</strong> or <strong>Mainnet</strong> at the top right. If your wallet is on another chain, use <strong>Switch wallet network</strong> or <strong>Add network</strong>.</li>
          <li>You need a little QIE for gas. On Testnet, the Fund tab has <strong>Get 100 test QUSDC</strong>.</li>
        </ol>
      </div>

      <div className="app-panel" id="deals">
        <h2>Deals</h2>
        <p>A deal is a purchase order split into legs. Each leg pays one supplier, needs approval from named approvers, and settles on chain.</p>
        <ol className="guide-steps">
          <li>The supplier opens <Link to="/app/transfers/key">Transfers, Your key</Link> and shares their <strong>wallet address</strong>, their <strong>spending key</strong> and, if you want to seal terms, publishes their note key.</li>
          <li>Go to <Link to="/app/deals/new/deal">New deal</Link>. Step 1: deal ID and how many days it stays open.</li>
          <li>Step 2: for each leg enter a title, the supplier wallet and spending key, the amount in QUSDC, the approver wallets, how many approvals are needed, and optional terms such as <code>Incoterms: FOB</code>. Use <strong>Add leg</strong> for more suppliers.</li>
          <li>Step 3: review the total. Tick <strong>Seal titles and terms</strong> if only the people on each leg should read them. Every role then needs a published note key.</li>
          <li>Choose <strong>Create and fund</strong>. Your wallet asks twice: approve QUSDC, then deposit it into the vault. Stay on the page until it finishes. If funding fails, use <strong>Retry fund</strong>.</li>
          <li>Open the deal from <Link to="/app">Deals</Link>. On a leg, the originator or an approver approves a transfer. The originator also grants the supplier a mandate. The supplier then claims the payout, and a receipt is available afterwards.</li>
        </ol>
        <p className="app-note">Each person sees only their part of a deal. Amounts, addresses and approvals are visible to the API operator. Titles and terms are hidden from it when sealed.</p>
      </div>

      <div className="app-panel" id="business">
        <h2>Businesses</h2>
        <p>A business gets a readable <code>.qie</code> name, such as <code>acme.qie</code>, so others can pay it by name and so you can issue API keys.</p>
        <ol className="guide-steps">
          <li>Open <Link to="/app/business">Business</Link>. Enter a QIE ID, the legal name and a two-letter country code, then <strong>Register business</strong>. Your wallet signs one message.</li>
          <li>Use <strong>Check status</strong>. A verifier reviews each business. Until then you can still create and read deals with your wallet.</li>
          <li>Once verified, <strong>Create API key</strong> gives you a key for your systems and agents. It is shown once, so copy it then.</li>
          <li>Changing the legal name, country or key clears verification.</li>
        </ol>
      </div>

      <div className="app-panel" id="transfers">
        <h2>Confidential transfers</h2>
        <p>Move value inside a funded deal without showing the amounts on chain. The proof is made in your browser and takes about 30 seconds. Do not close the tab while it runs.</p>
        <ol className="guide-steps">
          <li><strong>Your key.</strong> Choose <strong>Create note key</strong>. Your wallet signs one message and nothing goes on chain. Then <strong>Publish note key</strong> once. After that, anyone can send you confidential transfers with your wallet address alone. The key is also saved encrypted on this device. You can export a password-protected backup or forget the device.</li>
          <li><strong>Fund.</strong> Enter an amount and days, then <strong>Fund the deal</strong>. This creates your first note.</li>
          <li><strong>Send.</strong> Pick a note, enter the amount to send and the recipient's note key, then <strong>Split and send</strong>. The recipient is looked up from the registry. If nobody has published that key, you will be told.</li>
          <li><strong>Inbox.</strong> The recipient opens Inbox, scans for notes sent to them and claims them. A note can also be withdrawn to tokens. Withdrawing makes the amount and address public.</li>
        </ol>
        <p className="app-note">Only the wallet that created a deal can send from it in this version, and the sender also learns the spend secret of the note they send. Keep your note key backup. Losing the device never loses funds, because the key can be derived again from your wallet.</p>
      </div>

      <div className="app-panel" id="privacy">
        <h2>What stays private</h2>
        <ul className="guide-steps">
          <li><strong>Hidden from chain observers:</strong> amounts and recipients of confidential transfers.</li>
          <li><strong>Public on chain:</strong> the funded total, claim payouts and withdrawals, and which note each spend uses.</li>
          <li><strong>Hidden from the API operator:</strong> sealed titles and terms, and confidential notes.</li>
          <li><strong>Visible to the API operator:</strong> amounts, addresses and approvals of API deals.</li>
        </ul>
      </div>
    </section>
  );
}
