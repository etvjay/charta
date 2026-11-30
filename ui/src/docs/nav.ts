export interface NavItem {
  title: string;
  path: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const DOCS_NAV: NavSection[] = [
  {
    title: "Start",
    items: [
      { title: "Introduction", path: "/docs" },
      { title: "Quickstart", path: "/docs/quickstart" },
      { title: "Onboard a business", path: "/docs/onboarding" },
    ],
  },
  {
    title: "Concepts",
    items: [
      { title: "Overview", path: "/docs/concepts/overview" },
      { title: "Note keys and the registry", path: "/docs/concepts/note-keys" },
      { title: "What is public", path: "/docs/concepts/public-vs-private" },
    ],
  },
  {
    title: "Reference",
    items: [
      { title: "API reference", path: "/docs/api" },
      { title: "SDK", path: "/docs/sdk" },
      { title: "MCP server", path: "/docs/mcp" },
    ],
  },
];
