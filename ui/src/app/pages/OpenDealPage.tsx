import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DealSummary } from "../../api/client";
import { formatQusdc } from "../format";
import { useSession } from "../session";

export function OpenDealPage() {
  const { client, known, notes, network, address } = useSession();
  const [listed, setListed] = useState<DealSummary[]>([]);
  const [listError, setListError] = useState("");
  const [dealId, setDealId] = useState("");
  const navigate = useNavigate();
  const id = dealId.trim();

  useEffect(() => {
    let live = true;
    client()
      .listDeals()
      .then((r) => live && setListed(r.deals))
      .catch((err) => live && setListError(err instanceof Error ? err.message : "Could not load your deals"));
    return () => {
      live = false;
    };
  }, [client]);

  const extra = known.filter((k) => !listed.some((d) => d.dealId === k));

  return (
    <section>
      <h1>Deals</h1>
      <p className="app-note">Deals your wallet is part of. Open one to see the part you are allowed to see.</p>

      <div className="stat-cards">
        <div className="stat-card">
          <span className="stat-label">Deals</span>
          <strong className="stat-num">{listed.length + extra.length}</strong>
          <span className="pill pill-muted">your wallet</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Confidential notes</span>
          <strong className="stat-num">{notes.length}</strong>
          <Link to="/app/transfers/send" className="pill">Open notes</Link>
        </div>
        <div className="stat-card">
          <span className="stat-label">Network</span>
          <strong className="stat-num">{network === "mainnet" ? "Mainnet" : "Testnet"}</strong>
          <span className={"pill " + (network === "mainnet" ? "pill-warn" : "pill-ok")}>{network === "mainnet" ? "real QUSDC" : "test tokens"}</span>
        </div>
        <div className="stat-card stat-cta">
          <span className="stat-label">Move value privately</span>
          <Link to="/app/transfers/fund" className="btn btn-dark">Fund and send</Link>
          <span className="stat-hint">{address ? "Proof runs in your browser." : ""}</span>
        </div>
      </div>

      {listError && <p className="app-error">{listError}</p>}
      {listed.length > 0 || extra.length > 0 ? (
        <ul className="app-list" aria-label="Your deals">
          {listed.map((d) => (
            <li key={d.dealId}>
              <Link to={`/app/deals/${encodeURIComponent(d.dealId)}`}>{d.dealId}</Link>
              <span className="deal-meta">
                <span className={"pill " + (/active|funded|settled/i.test(d.status) ? "pill-ok" : "pill-muted")}>{d.status}</span>
                <span className="num">{formatQusdc(d.totalAmountBaseUnits)}</span>
              </span>
            </li>
          ))}
          {extra.map((k) => (
            <li key={k}>
              <Link to={`/app/deals/${encodeURIComponent(k)}`}>{k}</Link>
              <span className="deal-meta"><span className="pill pill-muted">Opened in this session</span></span>
            </li>
          ))}
        </ul>
      ) : (
        !listError && <p className="app-empty">No deals yet. Create one, or open a deal by its ID below.</p>
      )}

      <form
        className="app-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (id) navigate(`/app/deals/${encodeURIComponent(id)}`);
        }}
      >
        <label>
          Deal ID
          <input value={dealId} onChange={(e) => setDealId(e.target.value)} autoComplete="off" />
        </label>
        <div className="app-row">
          <button type="submit" className="btn btn-dark" disabled={!id}>
            Open deal
          </button>
          <Link to="/app/deals/new">Create a deal instead</Link>
        </div>
      </form>
    </section>
  );
}
