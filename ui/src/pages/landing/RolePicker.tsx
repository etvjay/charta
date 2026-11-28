import { useRef, useState } from "react";
import { ROLE_ORDER, ROLE_PREVIEWS, type RoleId } from "./rolePreviews";

const SHEET_VALUES: Record<string, string> = {
  "Every leg": "3 legs",
  "Net payout": "per leg",
  "Unit price": "4.20 QUSDC",
  "Internal margin": "6.5%",
  "Delivery port": "Rotterdam",
};

export function RolePicker() {
  const [role, setRole] = useState<RoleId>("SUPPLIER");
  const refs = useRef<Record<RoleId, HTMLButtonElement | null>>({
    ORIGINATOR: null,
    SUPPLIER: null,
    AUDITOR: null,
  });
  const preview = ROLE_PREVIEWS[role];

  function move(delta: number) {
    const next = ROLE_ORDER[(ROLE_ORDER.indexOf(role) + delta + ROLE_ORDER.length) % ROLE_ORDER.length];
    setRole(next);
    refs.current[next]?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    }
  }

  return (
    <div className="role-picker">
      <div role="radiogroup" aria-label="View the deal as" className="role-radios" onKeyDown={onKeyDown}>
        <span className="role-radios-label">View the deal as</span>
        {ROLE_ORDER.map((id) => (
          <button
            key={id}
            ref={(el) => {
              refs.current[id] = el;
            }}
            type="button"
            role="radio"
            aria-checked={role === id}
            tabIndex={role === id ? 0 : -1}
            className={role === id ? "role-radio selected" : "role-radio"}
            onClick={() => setRole(id)}
          >
            {ROLE_PREVIEWS[id].label}
          </button>
        ))}
      </div>
      <div className="deal-sheet" aria-live="polite">
        <div className="deal-sheet-head">
          <strong>{preview.title}</strong>
          <span className="deal-sheet-note">Illustrative data. Live views arrive with the app.</span>
        </div>
        <div className="deal-sheet-amount num">{preview.amount}</div>
        <table className="deal-sheet-table">
          <caption className="sr-only">Deal sheet as seen by {preview.label}</caption>
          <tbody data-testid="visible-fields">
            {preview.visible.map((f) => (
              <tr key={f}>
                <th scope="row">{f}</th>
                <td className="num">{SHEET_VALUES[f] ?? ""}</td>
              </tr>
            ))}
          </tbody>
          <tbody data-testid="hidden-fields">
            {preview.hidden.length === 0 ? (
              <tr>
                <th scope="row">Nothing</th>
                <td />
              </tr>
            ) : (
              preview.hidden.map((f) => (
                <tr key={f} className="redacted">
                  <th scope="row">{f}</th>
                  <td>
                    <span className="redaction" aria-hidden="true" />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
