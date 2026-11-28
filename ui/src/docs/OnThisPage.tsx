import { slugify } from "./content";

export function OnThisPage({ headings }: { headings: string[] }) {
  if (headings.length === 0) return null;
  return (
    <nav className="docs-toc" aria-label="On this page">
      <h3>On this page</h3>
      <ul>
        {headings.map((h) => (
          <li key={h}>
            <a href={`#${slugify(h)}`}>{h}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
