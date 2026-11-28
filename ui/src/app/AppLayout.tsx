import { useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { shortHex } from "./format";
import { NETWORKS, type NetworkKey } from "./networks";
import { useSession } from "./session";

export function AppLayout() {
  const session = useSession();
  const { pathname } = useLocation();
  const [switchError, setSwitchError] = useState("");
  const onConnect = pathname === "/app/connect";
  const gated = !session.connected && !onConnect;
  const wrongChain = session.signer && session.walletChainId !== null && session.walletChainId !== session.chain.chainId;

  async function onSwitch() {
    setSwitchError("");
    try {
      await session.switchWalletNetwork();
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : "Could not switch the network");
    }
  }

  return (
    <div className="app-shell">
      <aside className="app-side">
        <nav aria-label="App" className="app-nav">
          <NavLink to="/app/connect">Connect</NavLink>
          <NavLink to="/app" end>
            Deals
          </NavLink>
          <NavLink to="/app/deals/new">New deal</NavLink>
        </nav>

        <div className="app-conn">
          {session.connected ? (
            <p className="app-conn-line">
              <span className="app-dot" aria-hidden="true" />
              <span>{shortHex(session.address)}</span>
            </p>
          ) : (
            <p className="app-conn-line">Not connected</p>
          )}
          <div role="group" aria-label="Choose network" className="app-seg">
            {(["testnet", "mainnet"] as NetworkKey[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={session.network === key}
                className={session.network === key ? "on" : ""}
                onClick={() => session.selectNetwork(key)}
              >
                {key === "testnet" ? "Testnet" : "Mainnet"}
              </button>
            ))}
          </div>
          <p className="app-side-note">{NETWORKS[session.network].label}</p>
          {session.network === "mainnet" && <p className="app-side-note">Mainnet moves real QUSDC.</p>}
        </div>
      </aside>

      <main className="app-main">
        {wrongChain && (
          <div role="status" className="app-warn">
            <p>
              Your wallet is on chain {session.walletChainId}. This app is set to {NETWORKS[session.network].label}.
            </p>
            <button type="button" className="btn btn-outline" onClick={onSwitch}>
              Switch wallet network
            </button>
            {switchError && <p className="app-error">{switchError}</p>}
          </div>
        )}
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
