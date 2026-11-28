import { Card } from "../../components/Card";
import { QieText } from "../../components/QieText";

export function Bento() {
  return (
    <section className="bento-section">
      <div className="bento-head">
        <span className="label">Why Charta</span>
        <h2>One transaction. Each party sees only their part.</h2>
      </div>
      <div className="bento">
        <Card>
          <h3>Scoped views</h3>
          <p>
            Each party gets only the legs and fields meant for them. This is access control in the API, not
            cryptography.
          </p>
        </Card>
        <Card>
          <h3>Per-transfer approvals</h3>
          <p>An approver signs one exact transfer. A leg can have up to 16 signers, and revoking a mandate cancels its approvals.</p>
        </Card>
        <Card>
          <h3>Stealth payouts</h3>
          <p>
            Payouts go to one-time addresses on <QieText>QIE</QieText>. Claim payouts are public: the amount and the
            destination show on chain.
          </p>
        </Card>
        <Card>
          <h3>Verifiable receipts</h3>
          <p>
            Merkle proofs and ISO 20022 exports, limited to the legs you are allowed to see, settled in{" "}
            <QieText>QUSDC</QieText>.
          </p>
        </Card>
      </div>
    </section>
  );
}
