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
        {view.dealId} <span className={`pill ${view.status === "SETTLED" ? "pill-ok" : view.status === "CANCELLED" ? "pill-muted" : "pill-accent"}`}>{view.status}</span>
      </h1>
      <div className="stat-cards">
        <div className="stat-card">
          <span className="stat-label">Legs settled</span>
          <span className="stat-num">{settled}</span>
          <span className="stat-hint">
            {settled} of {view.legs.length} legs settled
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Amount you can see</span>
          <span className="stat-num">{formatQusdc(String(view.legs.reduce((n, l) => n + BigInt(l.amountBaseUnits), 0n)))}</span>
          <span className="stat-hint">QUSDC</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Expires</span>
          <span className="stat-num">{new Date(view.expiresAt * 1000).toISOString().slice(5, 10)}</span>
          <span className="stat-hint">{new Date(view.expiresAt * 1000).toISOString().slice(0, 4)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Deal root</span>
          <Copyable value={view.dealRoot} label="deal root" />
        </div>
      </div>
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
