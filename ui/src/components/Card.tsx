import type { ReactNode } from "react";

export function Card({ tone = "soft", children }: { tone?: "soft" | "white"; children: ReactNode }) {
  return <div className={`card card-${tone}`}>{children}</div>;
}
