import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Link, useLocation } from "react-router-dom";
import { getDoc, h2Headings, slugify } from "./content";
import { DocsHome } from "./DocsHome";
import { OnThisPage } from "./OnThisPage";
import { Search } from "./Search";
import { Sidebar } from "./Sidebar";

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

export function DocsPage() {
  const { pathname } = useLocation();
  const doc = getDoc(pathname);

  return (
    <div className="docs">
      <aside className="docs-left">
        <Search />
        <Sidebar />
      </aside>
      <article className="docs-main">
        {doc ? (
          <>
            {doc.path === "/docs" && <DocsHome />}
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                h2: ({ children }) => <h2 id={slugify(textOf(children))}>{children}</h2>,
                a: ({ href, children }) =>
                  href && href.startsWith("/") ? <Link to={href}>{children}</Link> : <a href={href}>{children}</a>,
              }}
            >
              {doc.body}
            </ReactMarkdown>
          </>
        ) : (
          <div>
            <h1>Page not found</h1>
            <p>
              <Link to="/docs">Docs home</Link>
            </p>
          </div>
        )}
      </article>
      <aside className="docs-right">{doc && <OnThisPage headings={h2Headings(doc.body)} />}</aside>
    </div>
  );
}
