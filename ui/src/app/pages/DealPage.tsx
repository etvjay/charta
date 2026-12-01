import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ScopedDealView } from "../../api/client";
import { ROLE_LABEL, formatQusdc, shortHex } from "../format";
import { Copyable } from "../Copyable";
import { useSession } from "../session";
import type { OpenedLeg } from "../sealedTerms";
import { useOpenedLegs } from "../useOpenedLegs";

function legTitle(opened: OpenedLeg | undefined, plain: string): string {
  if (opened?.state === "open") return opened.title ?? plain;
  if (opened?.state === "locked" || opened?.state === "failed") return "Sealed";
  return plain;
}

export function DealPage() {
  const { id = "" } = useParams();
  const { loadDeal, address, noteKeyRing } = useSession();
  const [view, setView] = useState<ScopedDealView | null>(null);
  const [error, setError] = useState("");
  const openedLegs = useOpenedLegs(view, address, noteKeyRing);

  useEffect(() => {
    let live = true;
    setView(null);
    setError("");
    loadDeal(id)
      .then((v) => live && setView(v))
      .catch((err) => live && setError(err instanceof Error ? err.message : "Could not load the deal"));
    return () => {
      live = false;
    };
  }, [id, loadDeal]);

  if (error) {
    return (
      <section>
        <h1>{id}</h1>
        <p role="alert" className="app-error">
          {error}
        </p>
        <Link to="/app">Open another deal</Link>
      </section>
    );
  }
  if (!view) return <p className="app-status">Loading the deal</p>;

  const settled = view.legs.filter((l) => l.settledTxHash).length;
  return (
    <section>
      <h1>
        {view.dealId} <span className="badge">{view.status}</span>
      </h1>
      <dl className="app-facts">
        <div>
          <dt>Legs you can see</dt>
          <dd>
            {settled} of {view.legs.length} legs settled
          </dd>
        </div>
        <div>
          <dt>Expires</dt>
          <dd>{new Date(view.expiresAt * 1000).toISOString().slice(0, 10)}</dd>
        </div>
        <div>
          <dt>Deal root</dt>
          <dd>
            <Copyable value={view.dealRoot} label="deal root" />
          </dd>
        </div>
      </dl>
      <div className="app-table">
        <table>
          <thead>
            <tr>
              <th>Leg</th>
              <th>Title</th>
              <th>Your role</th>
              <th className="num">Amount</th>
              <th>Payout tx</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {view.legs.map((leg) => (
              <tr key={leg.legIndex}>
                <td>{leg.legIndex}</td>
                <td>{legTitle(openedLegs[leg.legIndex], leg.title)}</td>
                <td>{ROLE_LABEL[leg.role]}</td>
                <td className="num">{formatQusdc(leg.amountBaseUnits)}</td>
                <td>{leg.settledTxHash ? <Copyable value={leg.settledTxHash} label="payout transaction" kind="tx" /> : "Not settled"}</td>
                <td>
                  <Link to={`/app/deals/${encodeURIComponent(view.dealId)}/legs/${leg.legIndex}`} aria-label={`Open leg ${leg.legIndex}`}>
                    Open leg
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
