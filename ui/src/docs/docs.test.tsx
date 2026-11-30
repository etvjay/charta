import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { routes } from "../routes";
import { DOCS_NAV } from "./nav";
import { getDoc, h2Headings } from "./content";
import { searchDocs } from "./search";
import { CodeTabs } from "./CodeTabs";

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

describe("docs content", () => {
  it("every DOCS_NAV path has a content file", () => {
    const paths = DOCS_NAV.flatMap((s) => s.items.map((i) => i.path));
    expect(paths.length).toBeGreaterThanOrEqual(7);
    for (const p of paths) expect(getDoc(p), p).not.toBeNull();
  });

  it("public-vs-private says claim payouts are public", () => {
    expect(getDoc("/docs/concepts/public-vs-private")!.body).toMatch(/claim payouts are public/i);
  });

  it("the note key page names the registry addresses and the publish event", () => {
    const body = getDoc("/docs/concepts/note-keys")!.body;
    expect(body).toMatch(/0xCDb3519c7644Cd5B07e21391C1E73547a5ba41D6/);
    expect(body).toMatch(/0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00/);
    expect(body).toMatch(/NoteKeyPublished/);
  });

  it("public-vs-private says a published note key identifies its owner", () => {
    expect(getDoc("/docs/concepts/public-vs-private")!.body).toMatch(/published note key identifies its owner/i);
  });

  it("no docs page uses banned phrases", () => {
    for (const s of DOCS_NAV) {
      for (const i of s.items) {
        const body = getDoc(i.path)!.body;
        expect(body, i.path).not.toMatch(/zero leakage|private by default/i);
        expect(body.replace(/not M-of-N/gi, ""), i.path).not.toMatch(/M-of-N/i);
      }
    }
  });
});

describe("searchDocs", () => {
  it('finds public-vs-private for "stealth"', () => {
    const hits = searchDocs("stealth");
    expect(hits.map((h) => h.path)).toContain("/docs/concepts/public-vs-private");
  });

  it("returns [] for an empty query", () => {
    expect(searchDocs("")).toEqual([]);
    expect(searchDocs("   ")).toEqual([]);
  });

  it("does not throw on regex characters and returns []", () => {
    for (const q of ["(", "[", "*", "\\", "a(b", "$^"]) {
      expect(() => searchDocs(q)).not.toThrow();
    }
    expect(searchDocs("(")).toEqual([]);
  });
});

describe("docs shell", () => {
  it("unknown docs path shows Page not found with a link to /docs", () => {
    renderAt("/docs/does-not-exist");
    expect(screen.getByText("Page not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Docs home" })).toHaveAttribute("href", "/docs");
  });

  it("on this page lists the h2 headings of the current page", () => {
    renderAt("/docs/quickstart");
    const nav = screen.getByRole("navigation", { name: "On this page" });
    const headings = h2Headings(getDoc("/docs/quickstart")!.body);
    expect(headings.length).toBeGreaterThanOrEqual(2);
    for (const h of headings) expect(within(nav).getByText(h)).toBeInTheDocument();
  });

  it("sidebar links every nav page", () => {
    renderAt("/docs");
    const side = screen.getByRole("navigation", { name: "Docs" });
    for (const s of DOCS_NAV) for (const i of s.items) {
      expect(within(side).getByRole("link", { name: i.title })).toHaveAttribute("href", i.path);
    }
  });

  it("search box shows No results for a miss and never throws on (", async () => {
    renderAt("/docs");
    const box = screen.getByRole("searchbox", { name: "Search docs" });
    await userEvent.type(box, "zzzzqqqq");
    expect(screen.getByText("No results")).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, "(");
    expect(screen.getByText("No results")).toBeInTheDocument();
  });

  it("docs index shows the connect-your-agent box", () => {
    renderAt("/docs");
    expect(screen.getByText(/connect your agent/i)).toBeInTheDocument();
  });
});

describe("CodeTabs", () => {
  it("switches the visible code on click", async () => {
    render(
      <CodeTabs
        tabs={[
          { label: "One", code: "first-code" },
          { label: "Two", code: "second-code" },
        ]}
      />
    );
    expect(screen.getByText("first-code")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("second-code")).toBeInTheDocument();
    expect(screen.queryByText("first-code")).toBeNull();
  });
});
