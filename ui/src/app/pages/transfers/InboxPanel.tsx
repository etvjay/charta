import { ClaimList } from "../ClaimList";
import { useTransfers } from "./TransfersContext";

export function InboxPanel() {
  const { s, notesForYou, scanning, busy, claimsHeld, claim, claimError, refresh, cipher, setCipher, read, readOut } = useTransfers();
  return (
    <>
<div className="app-panel">
      <div className="panel-head">
        <h2>Notes for you</h2>
        {notesForYou && <span className="pill">{notesForYou.length} waiting</span>}
      </div>
      {!s.address ? (
        <p className="app-empty">Connect your wallet to see notes sent to you.</p>
      ) : !s.noteKey ? (
        <p className="app-empty">Create your note key to see notes sent to you.</p>
      ) : (
        <>
          {scanning && <p className="app-status">Checking the chain for notes…</p>}
          {notesForYou && <ClaimList rows={notesForYou} busy={busy} held={claimsHeld} onClaim={claim} />}
          {s.claimScan?.chainId === s.chain.chainId && s.claimScan.failedRanges.length > 0 && (
            <p role="status" className="app-warn">
              Some blocks could not be read. Refresh to try again.
            </p>
          )}
          {claimError && (
            <p role="alert" className="app-error">
              {claimError}
            </p>
          )}
          <div className="app-row">
            <button type="button" className="btn btn-outline" disabled={busy || scanning} onClick={refresh}>
              Refresh
            </button>
          </div>
        </>
      )}

      <details className="app-legacy">
        <summary>
          <h2>Import a note sent before this change</h2>
        </summary>
        <div className="app-form">
          <label>
            Encrypted note
            <input value={cipher} onChange={(e) => setCipher(e.target.value)} autoComplete="off" placeholder="0x…" />
          </label>
          <div className="app-row">
            <button type="button" className="btn btn-outline" disabled={!cipher.trim()} onClick={read}>
              Read note
            </button>
          </div>
          {readOut && <pre data-testid="read-note">{readOut}</pre>}
        </div>
      </details>
      </div>
    </>
  );
}
