import { useState } from "react";
import { Link } from "react-router-dom";
import { NETWORKS, type NetworkKey } from "../networks";
import { shortHex } from "../format";
import { useSession } from "../session";

export function ConnectPage() {
  const s = useSession();
  const [error, setError] = useState("");

  async function onConnect() {
    setError("");
    try {
      await s.connect();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect the wallet");
    }
  }

  return (
    <section>
      <h1>Connection</h1>
      <p className="app-note">
        The API key stays in this page's memory. It is not saved, and a reload clears it. Each API request is signed by your wallet, so
        the wallet will ask you to sign. This page never sees a private key.
      </p>

      <form className="app-form" onSubmit={(e) => e.preventDefault()}>
        <fieldset>
          <legend>API</legend>
          <label>
            API URL
            <input value={s.baseUrl} onChange={(e) => s.setBaseUrl(e.target.value)} inputMode="url" autoComplete="off" />
          </label>
          <label>
            API key
            <input type="password" value={s.apiKey} onChange={(e) => s.setApiKey(e.target.value)} autoComplete="off" />
          </label>
        </fieldset>

        <fieldset>
          <legend>Network</legend>
          <label>
            Network
            <select value={s.network} onChange={(e) => s.selectNetwork(e.target.value as NetworkKey)}>
              <option value="testnet">{NETWORKS.testnet.label}</option>
              <option value="mainnet">{NETWORKS.mainnet.label}</option>
            </select>
          </label>
          <label>
            Chain ID
            <input
              value={String(s.chain.chainId)}
              onChange={(e) => s.setChain({ ...s.chain, chainId: Number(e.target.value) || 0 })}
              inputMode="numeric"
            />
          </label>
          <label>
            Vault address
            <input value={s.chain.vault} onChange={(e) => s.setChain({ ...s.chain, vault: e.target.value.trim() })} autoComplete="off" />
          </label>
          <label>
            QUSDC address
            <input value={s.chain.token} onChange={(e) => s.setChain({ ...s.chain, token: e.target.value.trim() })} autoComplete="off" />
          </label>
        </fieldset>

        <fieldset>
          <legend>Wallet</legend>
          <div className="app-row">
            <button type="button" className="btn btn-outline" onClick={onConnect}>
              Connect wallet
            </button>
            {s.address && <span className="app-status">Connected {shortHex(s.address)}</span>}
          </div>
        </fieldset>
      </form>

      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}

      {s.connected && (
        <p>
          <Link className="btn btn-dark" to="/app">
            Continue
          </Link>
        </p>
      )}
    </section>
  );
}
