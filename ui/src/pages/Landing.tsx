import { Link } from "react-router-dom";
import { Button } from "../components/Button";
import { QieText } from "../components/QieText";
import { RolePicker } from "./landing/RolePicker";
import { Showcase } from "./landing/Showcase";
import { Stage } from "./landing/Stage";
import { Stats } from "./landing/Stats";

const STEPS = [
  { n: "1", title: "Write one deal sheet", body: "The buyer lists every payment (a leg): who gets paid, how much, and for what. Prices and margins stay with the buyer." },
  { n: "2", title: "Fund it once", body: "One transaction locks the total in QUSDC in a vault contract on QIE." },
  { n: "3", title: "Each party reads its own part", body: "A supplier sees its leg. An auditor sees what an audit needs. Hidden fields are removed before anything is sent." },
  { n: "4", title: "Approve, pay, keep a receipt", body: "Approvers sign each payment. The supplier claims to a one-time address. A receipt proves the payment without exposing other legs." },
];

const AUDIENCE = [
  { who: "Originator", what: "The company or agent that starts the deal. Writes the sheet, funds it, and grants who can approve and claim." },
  { who: "Supplier", what: "Gets paid for one leg. Sees its own amount and terms, and never sees the buyer's margin or the other suppliers." },
  { who: "Auditor", what: "Checks that payments match the deal. Sees amounts and receipts, not commercial terms." },
];

const ROWS = [
  { what: "The deal total, when funded", who: "Public on chain" },
  { what: "Claim payouts: amount and one-time destination", who: "Public on chain" },
  { what: "Who sees which leg and field", who: "Access control in the API, not cryptography. Whoever runs the API (the operator) can read what it stores." },
  { what: "Confidential transfers: amounts inside a funded deal", who: "Hidden by zero-knowledge proofs, made in your browser" },
];

function LockChip() {
  return (
    <span className="inline-chip" aria-hidden="true">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="11" width="14" height="9" rx="2" />
        <path d="M8 11V8a4 4 0 018 0v3" />
      </svg>
    </span>
  );
}

export function Landing() {
  return (
    <main>
      <section className="hero">
        <span className="hero-badge">
          <i aria-hidden="true" /> Multi-party deals on QIE
        </span>
        <h1>
          One deal. Each party <LockChip /> sees only its part.
        </h1>
        <p className="hero-sub">
          Charta lets companies and AI agents settle one deal in <QieText>QUSDC</QieText>. The buyer, the supplier and the auditor each get
          their own view, and every payment needs a signed approval.
        </p>
        <div className="hero-actions">
          <Button variant="dark" href="/app">
            Open the app
          </Button>
          <Button variant="outline" href="/docs">
            Read the docs
          </Button>
        </div>
      </section>
      <Stage>
        <RolePicker />
      </Stage>
      <Stats />
      <Showcase />

      <section className="section" id="how">
        <div className="section-head">
          <span className="label">How it works</span>
          <h2>From deal sheet to receipt in four steps</h2>
        </div>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n} className="tile">
              <span className="step-n">{s.n}</span>
              <strong>{s.title}</strong>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="section">
        <div className="section-head">
          <span className="label">Who it is for</span>
          <h2>Three roles, three views</h2>
        </div>
        <div className="roles">
          {AUDIENCE.map((a) => (
            <article key={a.who} className="tile">
              <h3>{a.who}</h3>
              <p>{a.what}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="section public-callout">
        <div className="section-head">
          <span className="label">What is public</span>
          <h2>What stays private, and what does not</h2>
        </div>
        <table className="truth">
          <caption className="sr-only">What is public and what is private</caption>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.what}>
                <th scope="row">{r.what}</th>
                <td>{r.who}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="section-note">
          Claim payouts are public. <Link to="/docs/concepts/public-vs-private">Read the full list</Link>.
        </p>
      </section>

      <section className="section dev-strip">
        <div>
          <span className="label">For developers</span>
          <h2>Build with it</h2>
          <p>A TypeScript SDK, an MCP server for agents, and a REST API, all on npm. No API key or URL needed on testnet: connect a wallet and go.</p>
          <code>npm install charta-sdk ethers</code>
        </div>
        <div className="dev-actions">
          <Button variant="dark" href="/docs/quickstart">
            Quickstart
          </Button>
          <Button variant="outline" href="/docs/api">
            API reference
          </Button>
        </div>
      </section>
    </main>
  );
}
