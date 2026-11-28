import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { routes } from "./routes";

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

describe("routes", () => {
  it("renders the landing headline at /", () => {
    renderAt("/");
    expect(screen.getByRole("heading", { level: 1, name: /one deal/i })).toBeInTheDocument();
  });

  it("unknown path renders the not-found page", () => {
    renderAt("/nope");
    expect(screen.getByText("Page not found")).toBeInTheDocument();
  });
});
