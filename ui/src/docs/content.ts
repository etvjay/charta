const files = import.meta.glob("./content/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export interface Doc {
  path: string;
  title: string;
  body: string;
}

function toPath(file: string): string {
  const rel = file.replace(/^\.\/content\//, "").replace(/\.md$/, "");
  return rel === "index" ? "/docs" : `/docs/${rel}`;
}

function titleOf(body: string): string {
  const m = body.match(/^# (.+)$/m);
  return m ? m[1].trim() : "Untitled";
}

const DOCS = new Map<string, Doc>(
  Object.entries(files).map(([file, body]) => {
    const path = toPath(file);
    return [path, { path, title: titleOf(body), body }];
  })
);

export function allDocs(): Doc[] {
  return [...DOCS.values()];
}

export function getDoc(path: string): Doc | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return DOCS.get(clean) ?? null;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

export function h2Headings(body: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of body.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    else if (!inFence && line.startsWith("## ")) out.push(line.slice(3).trim());
  }
  return out;
}
