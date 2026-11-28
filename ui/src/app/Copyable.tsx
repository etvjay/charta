import { useState } from "react";
import { shortHex } from "./format";
import { NETWORKS } from "./networks";
import { useSession } from "./session";

interface Props {
  value: string;
  label: string;
  kind?: "tx" | "address";
  full?: boolean;
}

export function Copyable({ value, label, kind, full }: Props) {
  const { network } = useSession();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const text = full ? value : shortHex(value);
  return (
    <span className="copyable">
      {kind ? (
        <a className="mono" href={`${NETWORKS[network].explorer}/${kind}/${value}`} target="_blank" rel="noreferrer" title={value}>
          {text}
        </a>
      ) : (
        <span className="mono" title={value}>
          {text}
        </span>
      )}
      <button type="button" className="copy-btn" aria-label={`Copy ${label}`} onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
