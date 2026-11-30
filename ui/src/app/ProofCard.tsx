import { useEffect, useState } from "react";
import type { Step } from "../transfers/chain";

const STAGES = ["Approve", "Encrypt", "Prove", "Send"] as const;

function stageOf(step: Step): number {
  if (step === "encrypt") return 1;
  if (step === "prove") return 2;
  if (step === "send" || step === "publish") return 3;
  return 0;
}

/** The proof takes about half a minute in the browser. The bar is an estimate, so it stalls at 96% until the step ends. */
const PROVE_SECONDS = 35;

export function ProofCard({ step, label }: { step: Step; label: string }) {
  const at = stageOf(step);
  const proving = step === "prove";
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!proving) return;
    setSeconds(0);
    const t = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [proving]);

  const pct = Math.min(96, Math.round((seconds / PROVE_SECONDS) * 100));
  return (
    <section className={"proof-card" + (proving ? " is-proving" : "")} aria-live="polite" aria-label="Transfer progress">
      <div className="proof-head">
        <div className="proof-orb" aria-hidden="true">
          <svg viewBox="0 0 48 48" width="48" height="48">
            <circle cx="24" cy="24" r="20" className="proof-track" />
            <circle cx="24" cy="24" r="20" className="proof-arc" />
            <circle cx="24" cy="24" r="6" className="proof-core" />
          </svg>
        </div>
        <div>
          <p className="proof-title">{proving ? "Making the proof in your browser" : label}</p>
          <p className="proof-sub">{proving ? "The chain will see the notes and the proof, not the amounts. Keep this tab open." : "Confirm in your wallet when it asks."}</p>
        </div>
        {proving && <span className="pill pill-accent proof-clock">{seconds}s</span>}
      </div>
      <ol className="proof-steps" aria-label="Stages">
        {STAGES.map((name, i) => (
          <li key={name} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>
            <span className="pill">{i < at ? "\u2713 " : ""}{name}</span>
          </li>
        ))}
      </ol>
      {proving && (
        <div className="proof-bar" role="progressbar" aria-label="Estimated proof progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span style={{ width: pct + "%" }} />
        </div>
      )}
    </section>
  );
}
