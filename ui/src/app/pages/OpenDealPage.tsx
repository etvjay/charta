import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

export function OpenDealPage() {
  const [dealId, setDealId] = useState("");
  const navigate = useNavigate();
  const id = dealId.trim();

  return (
    <section>
      <h1>Open a deal</h1>
      <p className="app-note">Enter a deal ID to see the part of it your wallet is allowed to see.</p>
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
