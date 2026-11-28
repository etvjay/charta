import { useState } from "react";
import { Link } from "react-router-dom";
import { searchDocs } from "./search";

export function Search() {
  const [query, setQuery] = useState("");
  const active = query.trim().length > 0;
  const hits = active ? searchDocs(query) : [];

  return (
    <div className="docs-search">
      <input
        type="search"
        aria-label="Search docs"
        placeholder="Search docs"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {active && (
        <div className="docs-search-results">
          {hits.length === 0 ? (
            <p>No results</p>
          ) : (
            <ul>
              {hits.map((h) => (
                <li key={h.path}>
                  <Link to={h.path} onClick={() => setQuery("")}>
                    <strong>{h.title}</strong>
                    <span>{h.snippet}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
