import { Link } from "react-router-dom";
import { CodeTabs } from "./CodeTabs";

const MCP_CONFIG = `{
  "mcpServers": {
    "charta": {
      "command": "node",
      "args": ["/path/to/charta/mcp/dist/index.js"],
      "env": {
        "CHARTA_API_URL": "http://127.0.0.1:4000",
        "CHARTA_API_KEY": "your-api-key",
        "CHARTA_SIGNER_PRIVATE_KEY": "your-signer-key"
      }
    }
  }
}`;

const PATHS = [
  { title: "Concepts", to: "/docs/concepts/overview", body: "Deals, legs, mandates, approvals, and what stays public." },
  { title: "Developers", to: "/docs/quickstart", body: "Run the API locally and create your first deal." },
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
