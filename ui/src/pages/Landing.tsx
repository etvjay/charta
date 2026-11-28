import { Link } from "react-router-dom";
import { Button } from "../components/Button";
import { Pill } from "../components/Pill";
import { QieText } from "../components/QieText";
import { Bento } from "./landing/Bento";
import { RolePicker } from "./landing/RolePicker";
import { Stats } from "./landing/Stats";

const STEPS = [
  { n: "1", title: "Fund one deal", body: "The originator funds a single deal sheet in QUSDC. The vault holds it." },
  { n: "2", title: "Share scoped views", body: "Each counterparty reads only their legs, with sensitive fields removed." },
  { n: "3", title: "Approve and claim", body: "Approvers sign each transfer. Suppliers claim to a one-time address." },
];

export function Landing() {
  return (
    <main>
      <section className="hero">
        <Pill>Confidential deals on QIE</Pill>
        <h1>One deal. A different view for every party.</h1>
        <p className="hero-sub">
          Coordinate multi-party B2B deals on one shared transaction in <QieText>QUSDC</QieText>. Pick a role to see
          what each party gets.
        </p>
        <RolePicker />
      </section>
      <Stats />
      <Bento />
      <section className="how" id="how">
        <h2>How it works</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="step-n">{s.n}</span>
              <strong>{s.title}</strong>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="public-callout">
        <h2>What is public</h2>
        <p>
          Claim payouts are public. The amount and the one-time destination appear on chain, and the API operator can
          read the deal fields it stores. <Link to="/docs/concepts/public-vs-private">Read the full list</Link>.
        </p>
      </section>
      <section className="dev-strip">
        <div>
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
    </main>
  );
}
