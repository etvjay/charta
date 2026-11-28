import type { ReactNode } from "react";

export function QieText({ children }: { children: ReactNode }) {
  return <span className="qie-text">{children}</span>;
}
