import type { RouteObject } from "react-router-dom";
import { Link } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AppSoon } from "./pages/AppSoon";
import { Landing } from "./pages/Landing";
import { DocsPage } from "./docs/DocsPage";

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

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { path: "/", element: <Landing /> },
      { path: "/app", element: <AppSoon /> },
      { path: "/docs", element: <DocsPage /> },
      { path: "/docs/*", element: <DocsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
