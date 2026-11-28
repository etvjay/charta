import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, RouterProvider, createMemoryRouter, useLocation } from "react-router-dom";
import { routes } from "./routes";
import { getDoc } from "./docs/content";
import { CodeTabs } from "./docs/CodeTabs";
import { Button } from "./components/Button";
import { Footer } from "./components/Footer";
import { Landing } from "./pages/Landing";

function renderAt(path: string) {
  return render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />);
}

function Probe() {
  return <span data-testid="loc">{useLocation().pathname}</span>;
}

describe("docs index order", () => {
  it("shows the page title before the connect-your-agent box", () => {
    renderAt("/docs");
    const h1 = screen.getByRole("heading", { level: 1, name: "Charta documentation" });
    const agent = screen.getByRole("heading", { name: "Connect your agent" });
    expect(h1.compareDocumentPosition(agent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("npm honesty", () => {
  it("footer says the SDK is not on npm and shows the build command", () => {
    render(
      <MemoryRouter>
        <Footer />
      </MemoryRouter>
    );
    expect(screen.getByText(/not on npm yet/i)).toBeInTheDocument();
    expect(screen.getByText("cd sdk && npm install && npm run build")).toBeInTheDocument();
    expect(screen.queryByText("npm install charta-sdk")).toBeNull();
  });

  it("landing does not present an unpublished install command", () => {
    const { container } = render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );
    expect(container.textContent).not.toMatch(/npm install charta-sdk/);
    expect(container.textContent).toMatch(/not on npm yet/i);
  });
});

describe("quickstart accuracy", () => {
  const body = getDoc("/docs/quickstart")!.body;
  it("tells readers to export the env file before starting the API", () => {
    expect(body).toMatch(/set -a/);
  });
  it("shows the API_KEYS_JSON shape", () => {
    expect(body).toMatch(/"actorAddress"/);
    expect(body).toMatch(/"qieId"/);
  });
  it("shows the full health response", () => {
    expect(body).toContain('{"status":"ok","service":"qie-scoped-deal-api"}');
  });
  it("names every createAndFundDeal argument group", () => {
    expect(body).toMatch(/total amount/i);
    expect(body).toMatch(/expiry/i);
  });
});

describe("public list completeness", () => {
  const body = getDoc("/docs/concepts/public-vs-private")!.body;
  it("lists encrypted JoinSplit output notes and refund amounts", () => {
    expect(body).toMatch(/EncryptedNoteCreated/);
    expect(body).toMatch(/DealRefunded/);
  });
});

describe("CodeTabs accessibility", () => {
  const tabs = [
    { label: "One", code: "first" },
    { label: "Two", code: "second" },
  ];
  it("keeps Copy outside the tablist", () => {
    render(<CodeTabs tabs={tabs} />);
    expect(screen.getByRole("button", { name: "Copy" }).closest('[role="tablist"]')).toBeNull();
  });
  it("links each tab to the panel and uses roving tabindex", () => {
    render(<CodeTabs tabs={tabs} />);
    const one = screen.getByRole("tab", { name: "One" });
    const two = screen.getByRole("tab", { name: "Two" });
    expect(screen.getByRole("tabpanel").id).toBe(one.getAttribute("aria-controls"));
    expect(one).toHaveAttribute("tabindex", "0");
    expect(two).toHaveAttribute("tabindex", "-1");
  });
  it("arrow keys move between tabs", async () => {
    render(<CodeTabs tabs={tabs} />);
    await userEvent.click(screen.getByRole("tab", { name: "One" }));
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Button internal links", () => {
  it("navigates inside the app without a page reload", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Button variant="dark" href="/docs">Docs</Button>
        <Probe />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("link", { name: "Docs" }));
    expect(screen.getByTestId("loc")).toHaveTextContent("/docs");
  });
  it("keeps external links as plain anchors with rel", () => {
    render(
      <MemoryRouter>
        <Button variant="light" href="https://example.com">Out</Button>
      </MemoryRouter>
    );
    const a = screen.getByRole("link", { name: "Out" });
    expect(a).toHaveAttribute("href", "https://example.com");
    expect(a).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
  });
});
