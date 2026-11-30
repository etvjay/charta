import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProofCard } from "./ProofCard";

describe("proof card", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("marks earlier stages done and the current one active", () => {
    render(<ProofCard step="encrypt" label="Encrypting the new notes" />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.className)).toEqual(["done", "now", "", ""]);
    expect(screen.getByText("Encrypting the new notes")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("counts seconds while proving and holds the bar below 100%", () => {
    render(<ProofCard step="prove" label="x" />);
    expect(screen.getByText("Making the proof in your browser")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    act(() => void vi.advanceTimersByTime(10000));
    expect(screen.getByText("10s")).toBeInTheDocument();
    expect(Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"))).toBeGreaterThan(20);
    act(() => void vi.advanceTimersByTime(120000));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "96");
  });

  it("restarts the clock when proving starts again", () => {
    const { rerender } = render(<ProofCard step="prove" label="x" />);
    act(() => void vi.advanceTimersByTime(5000));
    rerender(<ProofCard step="send" label="Send the transfer in your wallet" />);
    rerender(<ProofCard step="prove" label="x" />);
    expect(screen.getByText("0s")).toBeInTheDocument();
  });
});
