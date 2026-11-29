import { useEffect } from "react";
import type { RouteObject } from "react-router-dom";
import { Link } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AppRoot } from "./app/AppRoot";
import { appChildren } from "./app/routes";
import { Landing } from "./pages/Landing";
import { DocsPage } from "./docs/DocsPage";

function NotFound() {
  useEffect(() => {
    const previous = document.title;
    document.title = "Page not found | Charta";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    return () => {
      document.title = previous;
      meta.remove();
    };
  }, []);
  return (
    <main className="container">
      <p className="app-note">Error 404</p>
      <h1>Page not found</h1>
      <p>That address does not exist on this site.</p>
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
      { path: "/app", element: <AppRoot />, children: appChildren },
      { path: "/docs", element: <DocsPage /> },
      { path: "/docs/*", element: <DocsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
