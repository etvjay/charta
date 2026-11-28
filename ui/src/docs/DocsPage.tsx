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

const MARKDOWN_COMPONENTS = {
  h2: ({ children }: { children?: ReactNode }) => <h2 id={slugify(textOf(children))}>{children}</h2>,
  a: ({ href, children }: { href?: string; children?: ReactNode }) =>
    href && href.startsWith("/") && !href.startsWith("//") ? (
      <Link to={href}>{children}</Link>
    ) : (
      <a href={href} rel="noreferrer">
        {children}
      </a>
    ),
};

function Markdown({ source }: { source: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
      {source}
    </ReactMarkdown>
  );
}

// The docs index puts its path cards and agent box after the title and intro, before the first section.
function splitAtFirstSection(body: string): [string, string] {
  const at = body.indexOf("\n## ");
  return at === -1 ? [body, ""] : [body.slice(0, at), body.slice(at + 1)];
}

export function DocsPage() {
  const { pathname } = useLocation();
  const doc = getDoc(pathname);
  const [head, rest] = doc && doc.path === "/docs" ? splitAtFirstSection(doc.body) : ["", doc?.body ?? ""];

  return (
    <div className="docs">
      <aside className="docs-left">
        <Search />
        <Sidebar />
      </aside>
      <article className="docs-main">
        {doc ? (
          <>
            {head && <Markdown source={head} />}
            {doc.path === "/docs" && <DocsHome />}
            <Markdown source={rest} />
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
