import type { ReactNode } from "react";

const LAND = [
  "M0 420 C120 380 200 450 330 410 S520 340 640 380 S860 450 1000 400 L1000 560 L0 560 Z",
  "M60 90 C140 60 230 80 280 130 S250 230 160 240 S30 170 60 90 Z",
  "M720 60 C800 30 900 50 940 110 S900 200 820 190 S690 120 720 60 Z",
];
const ROADS = [
  "M0 120 C200 160 300 60 520 110 S820 200 1000 140",
  "M0 300 C180 260 360 340 520 290 S800 230 1000 320",
  "M140 0 C170 140 120 260 190 400 S260 520 240 560",
  "M520 0 C480 120 560 220 500 330 S470 480 520 560",
  "M860 0 C830 130 900 250 840 360 S800 500 830 560",
  "M0 480 C250 450 420 520 700 470 S900 440 1000 480",
  "M300 0 C340 90 420 140 600 160 S800 120 1000 40",
];
const ROUTES = [
  "M140 125 C250 150 360 190 500 260",
  "M800 110 C720 150 620 200 500 260",
  "M880 340 C780 330 640 300 500 260",
  "M110 360 C230 340 360 300 500 260",
];

interface Pin {
  x: number;
  y: number;
  initial: string;
  label: string;
  tone: "ink" | "accent" | "soft";
}

const PINS: Pin[] = [
  { x: 14, y: 22, initial: "O", label: "Originator", tone: "ink" },
  { x: 80, y: 19, initial: "S", label: "Supplier", tone: "accent" },
  { x: 88, y: 61, initial: "A", label: "Auditor", tone: "soft" },
  { x: 11, y: 64, initial: "C", label: "Carrier", tone: "soft" },
];

export function Stage({ children }: { children: ReactNode }) {
  return (
    <section className="stage" aria-label="Deal preview">
      <svg className="stage-map" viewBox="0 0 1000 560" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <rect width="1000" height="560" fill="#f3f3f1" />
        {LAND.map((d) => (
          <path key={d} d={d} fill="#ebebe8" />
        ))}
        {ROADS.map((d) => (
          <path key={d} d={d} fill="none" stroke="#fff" strokeWidth="7" vectorEffect="non-scaling-stroke" />
        ))}
        {ROADS.map((d) => (
          <path key={"t" + d} d={d} fill="none" stroke="#e4e4e0" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
        {ROUTES.map((d) => (
          <path key={d} d={d} fill="none" stroke="#e8590c" strokeWidth="1.5" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" opacity="0.7" />
        ))}
      </svg>
      {PINS.map((p) => (
        <span key={p.label} className={"pin pin-" + p.tone} style={{ left: p.x + "%", top: p.y + "%" }} aria-hidden="true">
          <span className="pin-dot">{p.initial}</span>
          <span className="pin-label">{p.label}</span>
        </span>
      ))}
      <div className="stage-front">{children}</div>
      <span className="pin-legs" aria-hidden="true">
        3
      </span>
    </section>
  );
}
