import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NavBar } from "./NavBar";
import { Footer } from "./Footer";

function inRouter(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

function setWidth(px: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
}

import { Layout } from "./Layout";
import { MemoryRouter as MR, Route, Routes } from "react-router-dom";

describe("shell", () => {
  it("footer has no email input", () => {
    const { container } = inRouter(<Footer />);
    expect(container.querySelector('input[type="email"]')).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("footer shows the build-from-source command", () => {
    inRouter(<Footer />);
    expect(screen.getByText("cd sdk && npm install && npm run build")).toBeInTheDocument();
  });

  it("nav shows a menu button below 720px", () => {
    setWidth(600);
    inRouter(<NavBar />);
    expect(screen.getByRole("button", { name: /menu/i })).toBeInTheDocument();
  });

  it("nav shows inline links at desktop width", () => {
    setWidth(1280);
    inRouter(<NavBar />);
    expect(screen.queryByRole("button", { name: /menu/i })).toBeNull();
  });

  it("nav link to Docs points to /docs", () => {
    setWidth(1280);
    inRouter(<NavBar />);
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
  });

  it.each([["/", true], ["/app", false], ["/app/deals/new", false], ["/docs/quickstart", false]])("footer on %s: %s", (path, shown) => {
    render(
      <MR initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<p>page</p>} />
          </Route>
        </Routes>
      </MR>
    );
    expect(Boolean(document.querySelector("footer"))).toBe(shown);
  });
});
