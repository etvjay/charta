import { useId, useRef, useState } from "react";

export interface CodeTab {
  label: string;
  code: string;
}

export function CodeTabs({ tabs }: { tabs: CodeTab[] }) {
  const id = useId();
  const [active, setActive] = useState(0);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = tabs[active];
  const panelId = `${id}-panel`;

  function onKeyDown(e: React.KeyboardEvent) {
    const delta = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (delta === 0) return;
    e.preventDefault();
    const next = (active + delta + tabs.length) % tabs.length;
    setActive(next);
    refs.current[next]?.focus();
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    setTimeout(() => setCopy("idle"), 1500);
  }

  return (
    <div className="code-tabs">
      <div className="code-tabs-bar">
        <div role="tablist" className="code-tabs-list" onKeyDown={onKeyDown}>
          {tabs.map((t, i) => (
            <button
              key={t.label}
              ref={(el) => {
                refs.current[i] = el;
              }}
              id={`${id}-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={i === active}
              aria-controls={panelId}
              tabIndex={i === active ? 0 : -1}
              className={i === active ? "code-tab active" : "code-tab"}
              onClick={() => setActive(i)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="code-copy" onClick={copyCode}>
          {copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>
      <pre id={panelId} role="tabpanel" aria-labelledby={`${id}-tab-${active}`}>
        <code>{current.code}</code>
      </pre>
    </div>
  );
}
