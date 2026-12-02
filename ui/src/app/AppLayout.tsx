import { useState } from "react";
import type { WalletOption } from "../wallet/qieWallet";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Logo } from "../components/Logo";
import { shortHex } from "./format";
import { NETWORKS, type NetworkKey } from "./networks";
import { useSession } from "./session";

export function AppLayout() {
  const session = useSession();
  const { pathname } = useLocation();
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [choices, setChoices] = useState<WalletOption[]>([]);
  const onSettings = pathname === "/app/settings";
  const onTransfers = pathname.startsWith("/app/transfers");
  const wrongChain = session.signer && session.walletChainId !== null && session.walletChainId !== session.chain.chainId;

  async function onConnect() {
    setNotice("");
    try {
      const wallets = await session.listWallets();
      if (wallets.length > 1) {
        setChoices(wallets);
        return;
      }
      await session.connect(wallets[0]?.id);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not connect the wallet");
    }
  }

  async function onPick(id: string) {
    setNotice("");
    try {
      await session.connect(id);
      setChoices([]);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not connect the wallet");
    }
  }

  async function onAdd() {
    setNotice("");
    try {
      await session.addNetwork();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not add the network");
    }
  }

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(session.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setNotice("Could not copy. Select the address in your wallet instead.");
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

  const gate: "wallet" | null = !onSettings && !session.signer ? "wallet" : null;

  return (
    <div className="app-frame">
      <header className="app-top">
        <Link to="/" className="app-brand" aria-label="Charta home">
          <Logo />
          <span>Charta</span>
        </Link>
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
          <button type="button" className="btn btn-outline app-add-net" onClick={onAdd}>
            Add network
          </button>
          {session.signer ? (
            <span className="app-wallet-chip">
              <span className="app-dot" aria-hidden="true" />
              <span title={session.address}>{shortHex(session.address)}</span>
              <button type="button" className="app-copy" onClick={onCopy} aria-label={copied ? "Address copied" : "Copy wallet address"} title="Copy address">
                {copied ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>
                )}
              </button>
            </span>
          ) : (
            <button type="button" className="btn btn-dark" onClick={onConnect}>
              Connect wallet
            </button>
          )}
        </div>
      </header>

      <div className="app-body">
      <nav aria-label="App" className="app-side-nav">
        <NavLink to="/app" end>
          Deals
        </NavLink>
        <NavLink to="/app/deals/new">New deal</NavLink>
        <NavLink to="/app/transfers" className={onTransfers ? "active" : undefined}>
          Transfers
        </NavLink>
        <NavLink to="/app/business">Business</NavLink>
        <NavLink to="/app/guide">Guide</NavLink>
        <NavLink to="/app/settings">Settings</NavLink>
      </nav>
      <main className="app-main">
        {session.network === "mainnet" && <p className="app-side-note app-mainnet">Mainnet moves real QUSDC.</p>}
        {choices.length > 0 && !session.signer && (
          <div role="group" aria-label="Choose wallet" className="app-warn">
            <p>Choose a wallet.</p>
            {choices.map((c) => (
              <button key={c.id + c.name} type="button" className="btn btn-outline" onClick={() => onPick(c.id)}>
                {c.name}
              </button>
            ))}
          </div>
        )}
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
            <p className="app-note">Your wallet is your login. It signs every request to the API, and the signature never leaves your browser.</p>
            <div className="app-row">
              <button type="button" className="btn btn-dark" onClick={onConnect}>
                Connect a wallet
              </button>
              <span className="app-note">QIE Wallet, Keplr, Bitget and OKX work.</span>
            </div>
            <p className="app-note app-safety">Charta never asks for your seed phrase or private key. If any page asks for them, close it. Check that the address bar shows this site's real address before you sign.</p>
          </section>
        )}
        {!gate && <Outlet />}
      </main>
      </div>
    </div>
  );
}
