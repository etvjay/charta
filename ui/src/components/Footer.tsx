import { useState } from "react";
import { Link } from "react-router-dom";

const INSTALL = "npm install charta-sdk ethers";

const COLUMNS: { title: string; links: { label: string; to?: string; href?: string }[] }[] = [
  {
    title: "Product",
    links: [
      { label: "Overview", to: "/" },
      { label: "Open app", to: "/app" },
    ],
  },
  {
    title: "Developers",
    links: [
      { label: "Quickstart", to: "/docs/quickstart" },
      { label: "API reference", to: "/docs/api" },
      { label: "SDK", to: "/docs/sdk" },
      { label: "MCP server", to: "/docs/mcp" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Documentation", to: "/docs" },
      { label: "Concepts", to: "/docs/concepts/overview" },
      { label: "llms.txt", href: "/llms.txt" },
    ],
  },
  {
    title: "Trust",
    links: [{ label: "What is public", to: "/docs/concepts/public-vs-private" }],
  },
  {
    title: "Ecosystem",
    links: [
      { label: "QIE", href: "https://www.qie.digital" },
      { label: "QIE explorer", href: "https://mainnet.qie.digital" },
      { label: "QIE testnet explorer", href: "https://testnet.qie.digital" },
    ],
  },
];

function CopyInstall() {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(INSTALL);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="footer-install">
      <div className="footer-install-title">Start building</div>
      <p className="footer-install-note">On npm. No API key or URL needed on testnet.</p>
      <div className="footer-install-box">
        <code>{INSTALL}</code>
        <button type="button" className="btn btn-light" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <section className="footer-body">
        <div className="footer-grid">
          {COLUMNS.map((c) => (
            <div key={c.title}>
              <h3>{c.title}</h3>
              <ul>
                {c.links.map((l) => (
                  <li key={l.label}>
                    {l.to ? (
                      <Link to={l.to}>{l.label}</Link>
                    ) : (
                      <a href={l.href} target="_blank" rel="noreferrer">
                        {l.label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <CopyInstall />
        </div>
        <div className="footer-legal">
          <span>© 2026 Charta contributors. MIT license.</span>
          <span>Contracts on QIE Mainnet 1990 and Testnet 1983. Hosted app and API on testnet.</span>
        </div>
      </section>
    </footer>
  );
}
