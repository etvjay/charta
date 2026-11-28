import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AppPage } from "./AppPage";
import { ChartaApiError, type ScopedDealView } from "../api/client";

const signer = { getAddress: async () => "0xAbC0000000000000000000000000000000000001", signMessage: async () => "0xsig" };

const view: ScopedDealView = {
  dealId: "deal-1",
  dealIdBytes32: "0x" + "11".repeat(32),
  dealRoot: "0x" + "22".repeat(32),
  expiresAt: 1900000000,
  status: "FUNDED",
  viewerAddress: signer.getAddress.toString() && "0xAbC0000000000000000000000000000000000001",
  legs: [
    { legIndex: 0, role: "ACTOR", title: "Pallets", amountBaseUnits: "1500000", approvalThreshold: 1, declaredThreshold: 1, terms: { Item: "Pallets" }, settledTxHash: null },
    { legIndex: 1, role: "ACTOR", title: "Freight", amountBaseUnits: "250000", approvalThreshold: 2, declaredThreshold: 2, terms: {}, settledTxHash: "0x" + "ab".repeat(32) },
  ],
};

function setup(getView = vi.fn(async () => view)) {
  const makeClient = vi.fn(() => ({ getView }) as never);
  const connectWallet = vi.fn(async () => signer as never);
  render(
    <MemoryRouter>
      <AppPage makeClient={makeClient} connectWallet={connectWallet} />
    </MemoryRouter>
  );
  return { makeClient, connectWallet, getView };
}

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(screen.getByLabelText("API URL"));
  await user.type(screen.getByLabelText("API URL"), "http://localhost:8080");
  await user.type(screen.getByLabelText("API key"), "secret-key");
}

describe("AppPage", () => {
  it("keeps load disabled until the wallet is connected and fields are filled", async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByRole("button", { name: "Load deal" })).toBeDisabled();
    await fill(user);
    await user.type(screen.getByLabelText("Deal ID"), "deal-1");
    expect(screen.getByRole("button", { name: "Load deal" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findByText(/0xAbC0…0001/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load deal" })).toBeEnabled();
  });

  it("loads the scoped view and shows legs with USDC amounts", async () => {
    const user = userEvent.setup();
    const { makeClient, getView } = setup();
    await fill(user);
    await user.type(screen.getByLabelText("Deal ID"), "deal-1");
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    await user.click(await screen.findByRole("button", { name: "Load deal" }));
    expect(makeClient).toHaveBeenCalledWith({ baseUrl: "http://localhost:8080", apiKey: "secret-key", signer });
    expect(getView).toHaveBeenCalledWith("deal-1");
    expect(await screen.findByText("FUNDED")).toBeInTheDocument();
    expect(screen.getByText("1.5 QUSDC")).toBeInTheDocument();
    expect(screen.getByText("0.25 QUSDC")).toBeInTheDocument();
    expect(screen.getAllByText("Actor")).toHaveLength(2);
    expect(screen.getByText("Pallets", { selector: "td" })).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 legs settled|1 of 2 settled/i)).toBeInTheDocument();
  });

  it("shows an API error and hides stale results", async () => {
    const user = userEvent.setup();
    const getView = vi.fn().mockResolvedValueOnce(view).mockRejectedValueOnce(new ChartaApiError(404, "Deal not found"));
    setup(getView);
    await fill(user);
    await user.type(screen.getByLabelText("Deal ID"), "deal-1");
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    await user.click(await screen.findByRole("button", { name: "Load deal" }));
    await screen.findByText("FUNDED");
    await user.click(screen.getByRole("button", { name: "Load deal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Deal not found");
    expect(screen.queryByText("FUNDED")).not.toBeInTheDocument();
  });

  it("shows a wallet error when connecting fails", async () => {
    const user = userEvent.setup();
    const connectWallet = vi.fn(async () => { throw new Error("QIE Wallet not found"); });
    render(
      <MemoryRouter>
        <AppPage makeClient={vi.fn()} connectWallet={connectWallet} />
      </MemoryRouter>
    );
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("QIE Wallet not found");
  });

  it("never writes the API key to storage", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(Storage.prototype, "setItem");
    setup();
    await user.type(screen.getByLabelText("API key"), "secret-key");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
    spy.mockRestore();
    await waitFor(() => undefined);
  });
});
