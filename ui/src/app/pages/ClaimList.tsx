import { Copyable } from "../Copyable";
import { formatQusdc } from "../format";
import type { ClaimRow } from "../../transfers/claims";
import type { IncomingNote } from "../../transfers/incoming";

/** `held` is the reason claims are held for this wallet, or null. A held claim shows no button. */
export function ClaimList({ rows, busy, held, onClaim }: { rows: ClaimRow[]; busy: boolean; held: string | null; onClaim: (incoming: IncomingNote) => void }) {
  return (
    <>
      {held && (
        <p role="status" className="app-warn">
          {held}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="app-empty">No notes for you yet.</p>
      ) : (
        <ul className="app-actions" aria-label="Notes for you">
          {rows.map((row) => (
            <li key={row.note.commitment} className="app-action">
              <p>
                <strong className="num">{formatQusdc(row.note.note.amountBaseUnits)}</strong> from deal <Copyable value={row.note.note.dealId} label="deal ID" />
              </p>
              {row.status.claimable && !held && (
                <button type="button" className="btn btn-dark" disabled={busy} onClick={() => onClaim(row.note)}>
                  Claim
                </button>
              )}
              {!row.status.claimable && (
                <p role="status" className="app-note">
                  {row.status.reason}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
