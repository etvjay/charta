import { Copyable } from "../../Copyable";
import { MAX_LIVE_RECIPIENTS, sendRecords } from "../../../transfers/recipients";
import { NoteCard } from "./NoteCard";
import { useTransfers } from "./TransfersContext";

export function SendPanel() {
  const { s, legacyDeals, registry, busy, lookupWallet, lookupKey, sendTo, withdraw, recipientView, revokeRecipient } = useTransfers();
  return (
    <>
<div className="app-panel">
      <div className="panel-head">
        <h2>3. Your notes</h2>
        <span className="pill">{s.notes.length} held</span>
      </div>
      {legacyDeals.length > 0 && (
        <p role="status" className="app-warn">
          Deals made before this change cannot be recovered after a reload. Their balance returns through the refund after the deal expires.
        </p>
      )}
      {s.notes.length === 0 ? (
        <p className="app-empty">No notes yet. Funding a deal creates one. Notes live in this page only, so copy any you need to keep.</p>
      ) : (
        <ul className="app-actions" aria-label="Your notes">
          {s.notes.map((n) => (
            <NoteCard key={`${s.chain.chainId}:${n.salt}`} note={n} registry={registry} busy={busy} onLookup={lookupWallet} onLookupKey={lookupKey} onSend={sendTo} onWithdraw={withdraw} />
          ))}
        </ul>
      )}
      {recipientView && (
        <section className="app-action" aria-label="Recipients on this deal">
          <p>
            {recipientView.rows.length} of {MAX_LIVE_RECIPIENTS} recipients on this deal have a live right to claim. Revoke one to free a slot.
          </p>
          <ul>
            {recipientView.rows.map((row) => (
              <li key={row.wallet}>
                <Copyable value={row.wallet} label="recipient wallet" kind="address" />{" "}
                {row.revocable ? (
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={busy}
                    onClick={() => void revokeRecipient(recipientView.dealId, recipientView.legIndex, row.wallet)}
                  >
                    Revoke
                  </button>
                ) : (
                  <span className="app-note">
                    {sendRecords(recipientView.dealId, row.wallet).length > 0
                      ? "Has a note not claimed yet."
                      : "Not sent from this page, so its notes cannot be checked here."}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      </div>
    </>
  );
}
