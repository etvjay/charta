import { Link } from "react-router-dom";
import { CodeTabs } from "./CodeTabs";

const MCP_CONFIG = `{
  "mcpServers": {
    "charta": {
      "command": "npx",
      "args": ["-y", "charta-mcp-server"],
      "env": {
        "CHARTA_SIGNER_PRIVATE_KEY": "your-signer-key"
      }
    }
  }
}`;

const PATHS = [
  { title: "Concepts", to: "/docs/concepts/overview", body: "Deals, legs, mandates, approvals, and what stays public." },
  { title: "Developers", to: "/docs/quickstart", body: "Install the SDK and create your first deal on testnet." },
  { title: "Integrators", to: "/docs/api", body: "REST API, request signing, webhooks, and the MCP server." },
];

export function DocsHome() {
  return (
    <div className="docs-home">
      <div className="docs-paths">
        {PATHS.map((p) => (
          <Link key={p.to} to={p.to} className="docs-path">
            <strong>{p.title}</strong>
            <span>{p.body}</span>
          </Link>
        ))}
      </div>
      <section className="docs-agent">
        <h2>Connect your agent</h2>
        <p>Give an AI agent the Charta tools through the MCP server, or point it at the plain-text index.</p>
        <CodeTabs
          tabs={[
            { label: "MCP config", code: MCP_CONFIG },
            { label: "llms.txt", code: `${window.location.origin}/llms.txt` },
          ]}
        />
      </section>
    </div>
  );
}
