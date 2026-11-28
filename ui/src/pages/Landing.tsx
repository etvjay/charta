import { Link } from "react-router-dom";
import { Button } from "../components/Button";
import { QieText } from "../components/QieText";
import { RolePicker } from "./landing/RolePicker";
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
  { what: "Who sees which leg and field", who: "Access control in the API, not cryptography. The API operator can read what it stores." },
  { what: "Confidential transfers: amounts inside a funded deal", who: "Hidden by zero-knowledge proofs, made in your browser" },
];

export function Landing() {
  return (
    <main>
      <section className="hero">
        <span className="label">Payments for deals with more than two parties</span>
        <h1>One deal. Each party sees only its part.</h1>
        <p className="hero-sub">
          Charta lets companies and AI agents settle a multi-party deal in <QieText>QUSDC</QieText> on QIE. The buyer, the supplier and
          the auditor each get their own view, and every payment needs a signed approval.
        </p>
        <div className="hero-actions">
          <Button variant="dark" href="/app">
            Open the app
          </Button>
          <Button variant="outline" href="/docs">
            Read the docs
          </Button>
        </div>
        <RolePicker />
      </section>

      <section className="band" id="why">
        <div className="band-head">
          <span className="label">The problem</span>
          <h2>A shared payment shows everyone everything</h2>
        </div>
        <div className="compare">
          <article className="panel">
            <h3>Without Charta</h3>
            <p>
              One payment for a deal exposes prices and partners to everyone involved. Splitting it into separate payments hides them, but
              you lose a single record of the deal.
            </p>
          </article>
          <article className="panel panel-accent">
            <h3>With Charta</h3>
            <p>
              One deal sheet and one funding transaction. Each party reads only its legs. Payments settle on chain with approvals and
              receipts.
            </p>
          </article>
        </div>
      </section>

      <section className="band" id="how">
        <div className="band-head">
          <span className="label">How it works</span>
          <h2>From deal sheet to receipt in four steps</h2>
        </div>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n} className="panel">
              <span className="step-n">{s.n}</span>
              <strong>{s.title}</strong>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band">
        <div className="band-head">
          <span className="label">Who it is for</span>
          <h2>Three roles, three views</h2>
        </div>
        <div className="roles">
          {AUDIENCE.map((a) => (
            <article key={a.who} className="panel">
              <h3>{a.who}</h3>
              <p>{a.what}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="band public-callout">
        <div className="band-head">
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
        <p>
          Claim payouts are public. <Link to="/docs/concepts/public-vs-private">Read the full list</Link>.
        </p>
      </section>

      <section className="band dev-strip">
        <div>
          <span className="label">For developers</span>
          <h2>Build with it</h2>
          <p>A TypeScript SDK, an MCP server for agents, and a REST API. Not on npm yet: build the SDK from the repository.</p>
          <code>cd sdk && npm install && npm run build</code>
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
      <Stats />
    </main>
  );
}
