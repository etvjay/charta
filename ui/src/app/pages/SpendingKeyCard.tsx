import { useState } from "react";
import { Copyable } from "../Copyable";
import { spendingKeyForDeals } from "../spendingKey";
import { useSession } from "../session";

/** Shows the key a supplier gives the person paying them. One free signature, nothing goes on chain. */
export function SpendingKeyCard() {
  const { signer, address } = useSession();
  const [key, setKey] = useState("");
  const [forWallet, setForWallet] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const shown = key && forWallet === address ? key : "";

  async function show() {
    if (!signer) return;
    setBusy(true);
    setError("");
    try {
      setKey(await spendingKeyForDeals(signer));
      setForWallet(address);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the key");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-panel">
      <div className="panel-head">
        <h2>Your spending key</h2>
      </div>
      <p className="app-note">If you are a supplier, give this key and your wallet address to whoever is paying you. They need both to set up the deal.</p>
      {shown ? (
        <p>
          <Copyable value={shown} label="spending key" full />
        </p>
      ) : (
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !signer} onClick={show}>
            Show my spending key
          </button>
          <span className="app-note">Your wallet signs one free message.</span>
        </div>
      )}
      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}
    </div>
  );
}
