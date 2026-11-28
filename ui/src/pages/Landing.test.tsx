import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { Landing } from "./Landing";
import { Stats } from "./landing/Stats";

function renderLanding() {
  return render(
    <MemoryRouter>
      <Landing />
    </MemoryRouter>
  );
}

describe("landing", () => {
  it("role picker defaults to Supplier", () => {
    renderLanding();
    expect(screen.getByRole("radio", { name: "Supplier" })).toHaveAttribute("aria-checked", "true");
  });

  it("choosing Auditor swaps the preview and shows its hidden fields", async () => {
    renderLanding();
    await userEvent.click(screen.getByRole("radio", { name: "Auditor" }));
    expect(screen.getByRole("radio", { name: "Auditor" })).toHaveAttribute("aria-checked", "true");
    const hidden = screen.getByTestId("hidden-fields");
    expect(hidden).toHaveTextContent("Unit price");
    expect(hidden).toHaveTextContent("Internal margin");
  });

  it("arrow keys move the selected role", async () => {
    renderLanding();
    screen.getByRole("radio", { name: "Supplier" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Auditor" })).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Originator" })).toHaveAttribute("aria-checked", "true");
  });

  it("stats show 73, 2, 6, and 16 and nothing else numeric", () => {
    render(<Stats />);
    const values = screen.getAllByTestId("stat-value").map((el) => el.textContent);
    expect(values).toEqual(["73", "2", "6", "16"]);
    expect((screen.getByTestId("stats").textContent ?? "").match(/\d+/g)).toEqual(["73", "2", "6", "16"]);
  });

  it("landing copy has no banned phrases", () => {
    const { container } = renderLanding();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/m-of-n/i);
    expect(text).not.toMatch(/zero leakage/i);
    expect(text).not.toMatch(/private by default/i);
  });

  it("landing says claim payouts are public", () => {
    const { container } = renderLanding();
    expect(container.textContent).toMatch(/claim payouts are public/i);
  });

  it("shows the illustrative-data badge", () => {
    renderLanding();
    expect(screen.getByText(/illustrative data/i)).toBeInTheDocument();
  });
});
