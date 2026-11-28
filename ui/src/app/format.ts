export function formatQusdc(baseUnits: string): string {
  const raw = baseUnits.replace(/^0+(?=\d)/, "");
  const padded = raw.padStart(7, "0");
  const whole = padded.slice(0, -6);
  const frac = padded.slice(-6).replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""} QUSDC`;
}

export function shortHex(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

export const ROLE_LABEL = {
  ORIGINATOR: "Originator",
  ACTOR: "Actor",
  APPROVER: "Approver",
  OBSERVER: "Observer",
} as const;
