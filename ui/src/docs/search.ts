import { allDocs } from "./content";

export interface SearchHit {
  title: string;
  path: string;
  snippet: string;
}

export function searchDocs(query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!/[\p{L}\p{N}]/u.test(q)) return [];
  const hits: SearchHit[] = [];
  for (const doc of allDocs()) {
    const body = doc.body.toLowerCase();
    const inTitle = doc.title.toLowerCase().includes(q);
    const at = body.indexOf(q);
    if (!inTitle && at === -1) continue;
    const start = Math.max(0, (at === -1 ? 0 : at) - 50);
    const snippet = doc.body.slice(start, start + 140).replace(/\s+/g, " ").trim();
    hits.push({ title: doc.title, path: doc.path, snippet });
  }
  return hits;
}
