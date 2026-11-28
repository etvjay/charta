import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Button } from "./Button";
import { Card } from "./Card";
import { Pill } from "./Pill";
import { QieText } from "./QieText";

describe("primitives", () => {
  it("Button renders a link when href is set", () => {
    render(
      <MemoryRouter>
        <Button variant="dark" href="/docs">Docs</Button>
      </MemoryRouter>
    );
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "/docs");
  });

  it("Button renders a button otherwise", () => {
    render(<Button variant="light">Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toBeInTheDocument();
  });

  it("QieText wraps children in an element with class qie-text", () => {
    render(<QieText>QUSDC</QieText>);
    expect(screen.getByText("QUSDC")).toHaveClass("qie-text");
  });

  it("Card and Pill render their children", () => {
    render(
      <Card tone="soft">
        <Pill>Badge</Pill>
      </Card>
    );
    expect(screen.getByText("Badge")).toBeInTheDocument();
  });

  it("index.css has a prefers-reduced-motion block that zeroes --dur", () => {
    const css = readFileSync(resolve(__dirname, "../index.css"), "utf8");
    const block = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/);
    expect(block).not.toBeNull();
    expect(block![0]).toMatch(/--dur:\s*0ms/);
  });
});
