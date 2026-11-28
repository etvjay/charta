import type { RouteObject } from "react-router-dom";
import { Link } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AppSoon } from "./pages/AppSoon";

function NotFound() {
  return (
    <main className="container">
      <h1>Page not found</h1>
      <p>
        <Link to="/">Back to the site</Link> or <Link to="/docs">open the docs</Link>.
      </p>
    </main>
  );
}

function LandingPlaceholder() {
  return (
    <main className="container">
      <h1>One deal. A different view for every party.</h1>
    </main>
  );
}

function DocsPlaceholder() {
  return (
    <main className="container">
      <h1>Docs</h1>
    </main>
  );
}

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { path: "/", element: <LandingPlaceholder /> },
      { path: "/app", element: <AppSoon /> },
      { path: "/docs", element: <DocsPlaceholder /> },
      { path: "/docs/*", element: <DocsPlaceholder /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
