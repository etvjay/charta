import { useRef, useState } from "react";
import { ROLE_ORDER, ROLE_PREVIEWS, type RoleId } from "./rolePreviews";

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
      <div className="role-card" aria-live="polite">
        <div className="role-card-head">
          <strong>{preview.title}</strong>
          <span className="pill">Illustrative data. Live views arrive with the app.</span>
        </div>
        <div className="role-card-amount">{preview.amount}</div>
        <div className="role-card-cols">
          <div>
            <h4>Visible to this role</h4>
            <ul data-testid="visible-fields">
              {preview.visible.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
          <div>
            <h4>Hidden from this role</h4>
            <ul data-testid="hidden-fields">
              {preview.hidden.length === 0 ? <li>Nothing</li> : preview.hidden.map((f) => <li key={f}>{f}</li>)}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
