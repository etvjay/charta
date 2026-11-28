import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { shortHex } from "./format";
import { NETWORKS } from "./networks";
import { useSession } from "./session";

export function AppLayout() {
  const session = useSession();
  const { pathname } = useLocation();
  const onConnect = pathname === "/app/connect";
  const gated = !session.connected && !onConnect;

  return (
    <div className="app-shell">
      <div className="app-strip">
        <nav aria-label="App" className="app-nav">
          <NavLink to="/app/connect">Connect</NavLink>
          <NavLink to="/app" end>
            Open deal
          </NavLink>
          <NavLink to="/app/deals/new">New deal</NavLink>
        </nav>
        <p className="app-conn">
          {session.connected ? (
            <>
              <span className="app-dot" aria-hidden="true" />
              <span>{shortHex(session.address)}</span>
              <span>{NETWORKS[session.network].label}</span>
            </>
          ) : (
            <span>Not connected</span>
          )}
        </p>
      </div>
      <main className="container app-page">
        {gated ? (
          <section className="app-gate">
            <h1>Connect first</h1>
            <p className="app-note">Add your API key and wallet to open or create a deal.</p>
            <Link className="btn btn-dark" to="/app/connect">
              Go to connection
            </Link>
          </section>
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  );
}
