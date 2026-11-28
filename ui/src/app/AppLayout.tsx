import { useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Logo } from "../components/Logo";
import { shortHex } from "./format";
import { NETWORKS, type NetworkKey } from "./networks";
import { useSession } from "./session";

export function AppLayout() {
  const session = useSession();
  const { pathname } = useLocation();
  const [notice, setNotice] = useState("");
  const onSettings = pathname === "/app/settings";
  const wrongChain = session.signer && session.walletChainId !== null && session.walletChainId !== session.chain.chainId;

  async function onConnect() {
    setNotice("");
    try {
      await session.connect();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not connect the wallet");
    }
  }

  async function onSwitch() {
    setNotice("");
    try {
      await session.switchWalletNetwork();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not switch the network");
    }
  }

  let gate: "wallet" | "key" | null = null;
  if (!onSettings) {
    if (!session.signer) gate = "wallet";
    else if (!session.apiKey || !session.baseUrl.trim()) gate = "key";
  }

  return (
    <div className="app-frame">
      <header className="app-top">
        <Link to="/" className="app-brand" aria-label="Charta home">
          <Logo />
          <span>Charta</span>
        </Link>
        <nav aria-label="App" className="app-nav">
          <NavLink to="/app" end>
            Deals
          </NavLink>
          <NavLink to="/app/deals/new">New deal</NavLink>
          <NavLink to="/app/settings">Settings</NavLink>
        </nav>
        <div className="app-top-right">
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
          {session.signer ? (
            <span className="app-wallet-chip">
              <span className="app-dot" aria-hidden="true" />
              {shortHex(session.address)}
            </span>
          ) : (
            <button type="button" className="btn btn-dark" onClick={onConnect}>
              Connect wallet
            </button>
          )}
        </div>
      </header>

      <main className="app-main">
        {session.network === "mainnet" && <p className="app-side-note">Mainnet moves real QUSDC.</p>}
        {notice && (
          <p role="alert" className="app-error">
            {notice}
          </p>
        )}
        {wrongChain && (
          <div role="status" className="app-warn">
            <p>
              Your wallet is on chain {session.walletChainId}. This app is set to {NETWORKS[session.network].label}.
            </p>
            <button type="button" className="btn btn-outline" onClick={onSwitch}>
              Switch wallet network
            </button>
          </div>
        )}
        {gate === "wallet" && (
          <section className="app-gate">
            <h1>Connect your wallet</h1>
            <p className="app-note">Use the button at the top right. The wallet signs every request to the API, and it never leaves your browser.</p>
          </section>
        )}
        {gate === "key" && (
          <section className="app-gate">
            <h1>Add your API key</h1>
            <p className="app-note">The API needs the key your operator issued, and your wallet signature, on every request.</p>
            <Link className="btn btn-dark" to="/app/settings">
              Open settings
            </Link>
          </section>
        )}
        {!gate && <Outlet />}
      </main>
    </div>
  );
}
