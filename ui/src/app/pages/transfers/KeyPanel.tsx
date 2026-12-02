import { Copyable } from "../../Copyable";
import { formatCard } from "../../../transfers/card";
import { DeviceVault } from "../DeviceVault";
import { SpendingKeyCard } from "../SpendingKeyCard";
import { useTransfers } from "./TransfersContext";
import { REPUBLISH_WARNING } from "./shared";

export function KeyPanel() {
  const { s, registry, busy, makeKey, publishReady, keyNow, confirmRepublish, setConfirmRepublish, publish, publishNote } = useTransfers();
  return (
    <>
<div className="app-panel">
      <div className="panel-head">
        <h2>{registry ? "1. Your note key" : "1. Your card"}</h2>
        <span className={"pill " + (s.noteKey ? "pill-ok" : "pill-muted")}>{s.noteKey ? "Created" : "Not created"}</span>
      </div>
      {!s.noteKey ? (
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !s.signer} onClick={makeKey}>
            Create note key
          </button>
          <span className="app-note">Your wallet signs one message. Nothing is sent to the chain. Next you publish it, so senders need only your wallet address.</span>
        </div>
      ) : s.address && registry ? (
        <p>
          Your wallet is <Copyable value={s.address} label="wallet" full /> and your note key is{" "}
          <Copyable value={s.noteKey.publicKey} label="note key" full />. Publish it below once. After that, anyone can send you confidential
          transfers with your wallet address alone.
        </p>
      ) : s.address ? (
        <p>
          Share this card so others can send you notes. It holds your wallet and your note key:{" "}
          <Copyable value={formatCard(s.address, s.noteKey.publicKey)} label="card" full />
        </p>
      ) : (
        <p className="app-empty">{registry ? "Connect your wallet to show your note key." : "Connect your wallet to make your card."}</p>
      )}
      {s.address && s.noteKey && (
        <div className="app-row">
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy || !s.signer || !s.chain.noteKeyRegistry || !publishReady}
            onClick={keyNow?.state === "different" ? () => setConfirmRepublish(true) : publish}
          >
            Publish note key
          </button>
          <span className="app-note">{publishNote}</span>
        </div>
      )}
      {s.address && s.noteKey && confirmRepublish && keyNow?.state === "different" && (
        <div className="app-row">
          <span role="status" className="app-warn">
            {REPUBLISH_WARNING}
          </span>
          <button
            type="button"
            className="btn btn-dark"
            disabled={busy || !s.signer}
            onClick={() => {
              setConfirmRepublish(false);
              publish();
            }}
          >
            Publish new key
          </button>
          <button type="button" className="btn btn-outline" onClick={() => setConfirmRepublish(false)}>
            Keep current key
          </button>
        </div>
      )}

      </div>
      {s.address && <SpendingKeyCard />}
      {s.noteKey && <DeviceVault />}
    </>
  );
}
