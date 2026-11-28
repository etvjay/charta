import { Button } from "../../components/Button";

function ShieldIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  );
}

export function Showcase() {
  return (
    <section className="showcase" id="why">
      <div className="showcase-copy">
        <span className="label">&lsaquo; Why Charta</span>
        <h2>One payment for the whole deal, without showing everyone everything</h2>
        <p>
          A shared payment shows every price and partner to everyone on it. Separate payments hide them, but you lose a single record of the
          deal. Charta keeps one deal and gives each party only its own part.
        </p>
        <Button variant="dark" href="/docs/concepts/overview">
          Read the concepts
        </Button>
      </div>
      <div className="showcase-grid">
        <article className="tile">
          <div className="mock-field" aria-hidden="true">
            <span className="mock-glass" />
            Viewing as &ldquo;Supplier&rdquo;
          </div>
          <h3>Scoped views</h3>
          <p>Each party reads only the legs and fields meant for it. This is access control in the API, not cryptography.</p>
        </article>
        <article className="tile">
          <span className="tile-icon" aria-hidden="true">
            <ShieldIcon />
          </span>
          <h3>Approved, payment by payment</h3>
          <p>Every payment needs a signed approval for that exact transfer. A leg can have up to 16 approvers.</p>
        </article>
        <article className="tile tile-wide">
          <div className="tile-wide-copy">
            <h3>Confidential transfers</h3>
            <p>Split a funded note in your browser. The chain sees commitments and a proof, not the amounts.</p>
          </div>
          <div className="mini-stack" aria-hidden="true">
            <div className="mini-card mini-back">
              <span>Note</span>
              <i className="redaction" />
            </div>
            <div className="mini-card">
              <span>Receipt</span>
              <strong>Leg 2 paid</strong>
              <i className="redaction" />
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
