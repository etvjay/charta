const FACTS = [
  { value: "73", label: "Contract tests passing" },
  { value: "2", label: "PLONK verifiers" },
  { value: "6", label: "QUSDC decimals" },
  { value: "16", label: "Signers per leg" },
];

export function Stats() {
  return (
    <section className="stats" data-testid="stats" aria-label="Facts">
      {FACTS.map((f) => (
        <div key={f.label} className="stat">
          <span className="stat-value" data-testid="stat-value">
            {f.value}
          </span>
          <span className="stat-label">{f.label}</span>
        </div>
      ))}
    </section>
  );
}
