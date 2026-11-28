import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSession } from "../session";

export function OpenDealPage() {
  const { known, views } = useSession();
  const [dealId, setDealId] = useState("");
  const navigate = useNavigate();
  const id = dealId.trim();

  return (
    <section>
      <h1>Deals</h1>
      <p className="app-note">Deals you opened or created in this session. Open any deal by its ID to see the part your wallet is allowed to see.</p>

      {known.length > 0 ? (
        <ul className="app-list" aria-label="Deals in this session">
          {known.map((k) => (
            <li key={k}>
              <Link to={`/app/deals/${encodeURIComponent(k)}`}>{k}</Link>
              <span className="app-status">{views[k] ? `${views[k].status}, ${views[k].legs.length} leg${views[k].legs.length === 1 ? "" : "s"}` : "Not loaded"}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="app-empty">No deals yet. Open one by ID below, or create a new deal.</p>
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
