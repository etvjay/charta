import { Copyable } from "../Copyable";
import { formatQusdc } from "../format";
import type { ClaimRow } from "../../transfers/claims";
import type { IncomingNote } from "../../transfers/incoming";

export function ClaimList({ rows, busy, onClaim }: { rows: ClaimRow[]; busy: boolean; onClaim: (incoming: IncomingNote) => void }) {
  if (rows.length === 0) return <p className="app-empty">No notes for you yet.</p>;
  return (
    <ul className="app-actions" aria-label="Notes for you">
      {rows.map((row) => (
        <li key={row.note.commitment} className="app-action">
          <p>
            <strong className="num">{formatQusdc(row.note.note.amountBaseUnits)}</strong> from deal <Copyable value={row.note.note.dealId} label="deal ID" />
          </p>
          {row.status.claimable ? (
            <button type="button" className="btn btn-dark" disabled={busy} onClick={() => onClaim(row.note)}>
              Claim
            </button>
          ) : (
            <p role="status" className="app-note">
              {row.status.reason}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
