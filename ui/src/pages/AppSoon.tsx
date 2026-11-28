import { Link } from "react-router-dom";

export function AppSoon() {
  return (
    <main className="container">
      <h1>The live app is next</h1>
      <p>
        Scoped deal views, funding, approvals, and claims arrive in the next release. For now, read the{" "}
        <Link to="/docs/quickstart">quickstart</Link>.
      </p>
    </main>
  );
}
