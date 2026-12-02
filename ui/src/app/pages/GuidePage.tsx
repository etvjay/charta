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
          <li>Install a wallet that works with QIE (QIE Wallet, Keplr, Bitget or OKX) and press <strong>Connect wallet</strong>. Your wallet is your login. Charta never asks for your seed phrase.</li>
          <li>Choose <strong>Testnet</strong> to practise with free tokens, or <strong>Mainnet</strong> for real money.</li>
          <li>You need a tiny amount of QIE to pay network fees.</li>
        </ol>
      </div>

      <div className="app-panel" id="deals">
        <h2>Deals</h2>
        <p>A deal is a payment you lock up for a supplier. They only get the money once the people you chose have approved it.</p>
        <p><strong>If you are paying:</strong></p>
        <ol className="guide-steps">
          <li>Ask the supplier for their <strong>wallet address</strong> and their <strong>spending key</strong>. They find it on <Link to="/app/transfers/key">Transfers, Your key</Link>, under "Your spending key".</li>
          <li>Open <Link to="/app/deals/new/deal">New deal</Link>. Name it and pick how many days it stays open.</li>
          <li>Add what you are paying for: a title, the supplier's wallet and key, the amount, and who must approve.</li>
          <li>Press <strong>Create and fund</strong> and confirm in your wallet. The money is now locked.</li>
          <li>When the approvers say yes, the supplier collects the money.</li>
        </ol>
        <p><strong>If you are an approver or supplier:</strong> open the deal from <Link to="/app">Deals</Link>. Approvers press approve. Suppliers press claim once approved.</p>
        <p className="app-note">Tick "Seal titles and terms" to keep the description private. Everyone on the deal must have pressed Publish note key first. Amounts and wallet addresses are always visible to the Charta operator.</p>
      </div>

      <div className="app-panel" id="business">
        <h2>Businesses</h2>
        <p>A business gets a name like <code>acme.qie</code>, so people can find it by name and you can create API keys for your systems.</p>
        <ol className="guide-steps">
          <li>Open <Link to="/app/business">Business</Link>, enter a name, the legal name and your country code, then <strong>Register business</strong>.</li>
          <li>Someone at Charta checks it. Until then you can still use deals.</li>
          <li>Once checked, <strong>Create API key</strong>. It is shown once, so copy it.</li>
        </ol>
      </div>

      <div className="app-panel" id="transfers">
        <h2>Confidential transfers</h2>
        <p>Send money to someone without showing the amount on the public chain. Preparing a transfer takes about 30 seconds in your browser. Keep the tab open.</p>
        <p><strong>To receive:</strong></p>
        <ol className="guide-steps">
          <li>On <Link to="/app/transfers/key">Your key</Link>, press <strong>Create note key</strong>, then <strong>Publish note key</strong>. You do this once.</li>
          <li>Give people your wallet address. That is all they need.</li>
          <li>Open <strong>Inbox</strong> to see what was sent to you and collect it.</li>
        </ol>
        <p><strong>To send:</strong></p>
        <ol className="guide-steps">
          <li>On <strong>Fund</strong>, enter an amount and press <strong>Fund the deal</strong>. This makes your first note.</li>
          <li>On <strong>Send</strong>, enter the amount and the recipient's wallet address, then <strong>Confirm and send</strong>.</li>
        </ol>
        <p className="app-note">The recipient must have published their note key once. Your note key is saved on this device. You can export a password-protected backup in Your key. Losing it never loses money, because your wallet can recreate it.</p>
      </div>

      <div className="app-panel" id="privacy">
        <h2>What stays private</h2>
        <ul className="guide-steps">
          <li><strong>Hidden from everyone:</strong> amounts and recipients of confidential transfers.</li>
          <li><strong>Public on the chain:</strong> the amount you fund, payouts, and withdrawals.</li>
          <li><strong>Visible to the Charta operator:</strong> amounts and wallet addresses of deals. Titles and terms too, unless you sealed them.</li>
        </ul>
      </div>
    </section>
  );
}
