import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { AppLayout } from "./AppLayout";
import { SessionProvider } from "./session";
import { appChildren } from "./routes";
import { ChartaApiError, type ScopedDealView } from "../api/client";

const ADDR = "0xAbC0000000000000000000000000000000000001";
const signer = { getAddress: async () => ADDR, signMessage: async () => "0xsig" } as never;
const D1 = "0x" + "99".repeat(32);

function leg(role: string, i = 0, extra: object = {}) {
  return {
    legIndex: i, role, title: i ? "Freight" : "Pallets", amountBaseUnits: i ? "250000" : "42000000", approvalThreshold: 1, declaredThreshold: 1,
    transferApprovals: [{ transferDigest: D1, approvedBy: [] }], terms: i ? {} : { Item: "Pallets" }, settledTxHash: null,
    stealthEnvelope: { stealthAddress: "0x" + "ee".repeat(20), ephemeralPubKey: "0x04", salt: "0x" + "77".repeat(32), commitment: "0x1", nullifier: "0x2" },
    ...extra,
  };
}
function viewOf(legs: unknown[]): ScopedDealView {
  return { dealId: "deal-1", dealIdBytes32: "0x" + "11".repeat(32), dealRoot: "0x" + "22".repeat(32), expiresAt: 1900000000, status: "FUNDED", viewerAddress: ADDR, legs } as never;
}
const created = {
  dealId: "deal-1", dealIdBytes32: "0x" + "11".repeat(32), dealSalt: "0x" + "22".repeat(32), dealRoot: "0x" + "33".repeat(32),
  totalAmountBaseUnits: "42000000", expiresAt: 1900000000, commitments: ["0x" + "44".repeat(32)], legThresholds: [1],
};

function mount(path: string, opts: { view?: ScopedDealView; connected?: boolean; getView?: ReturnType<typeof vi.fn>; connectWallet?: () => Promise<never> } = {}) {
  const client = {
    getView: opts.getView ?? vi.fn(async () => opts.view ?? viewOf([leg("ACTOR")])),
    createDeal: vi.fn(async () => created),
    relayClaim: vi.fn(async () => ({ txHash: "0xclaimtx" })),
    getReceipt: vi.fn(async () => ({ receiptId: "r-1" })),
  };
  const chainOps = {
    fundDeal: vi.fn(async () => ({ approveTxHash: "0xapprovetx", fundTxHash: "0xfundtx" })),
    approveTransfer: vi.fn(async () => ({ txHash: "0xapprovedtx" })),
    grantMandate: vi.fn(async () => ({ txHash: "0xmandatetx" })),
    signClaim: vi.fn(async () => ({ signature: "0xclaimsig", actor: ADDR })),
  };
  const initial = opts.connected === false ? undefined : { baseUrl: "http://localhost:8080", apiKey: "k", signer, address: ADDR };
  const router = createMemoryRouter(
    [{
      path: "/app",
      element: (
        <SessionProvider makeClient={() => client as never} connectWallet={opts.connectWallet ?? (async () => signer)} chainOps={chainOps as never} now={() => 1800000000000} initial={initial}>
          <AppLayout />
        </SessionProvider>
      ),
      children: appChildren,
    }],
    { initialEntries: [path] }
  );
  render(<RouterProvider router={router} />);
  return { client, chainOps, router };
}

describe("connect page", () => {
  it("defaults to testnet and switches presets", async () => {
    const user = userEvent.setup();
    mount("/app/connect", { connected: false });
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1983");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b");
    await user.selectOptions(screen.getByLabelText("Network"), "mainnet");
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1990");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f");
    expect(screen.getByLabelText("QUSDC address")).toHaveValue("0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5");
  });

  it("connects the wallet and shows the short address", async () => {
    const user = userEvent.setup();
    mount("/app/connect", { connected: false });
    await user.type(screen.getByLabelText("API key"), "k");
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findAllByText(/0xAbC0…0001/)).not.toHaveLength(0);
    expect(screen.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/app");
  });

  it("shows a wallet error", async () => {
    const user = userEvent.setup();
    mount("/app/connect", { connected: false, connectWallet: async () => { throw new Error("QIE Wallet not found"); } });
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("QIE Wallet not found");
  });

  it("never writes the API key to storage and masks it", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(Storage.prototype, "setItem");
    mount("/app/connect", { connected: false });
    await user.type(screen.getByLabelText("API key"), "secret-key");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
    spy.mockRestore();
  });
});

describe("layout", () => {
  it("sends a visitor who is not connected to the connect page", () => {
    mount("/app", { connected: false });
    expect(screen.getByRole("link", { name: "Connect" })).toHaveAttribute("href", "/app/connect");
    expect(screen.queryByLabelText("Deal ID")).not.toBeInTheDocument();
  });

  it("shows the connection strip and nav when connected", () => {
    mount("/app");
    expect(screen.getByText(/0xAbC0…0001/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New deal" })).toHaveAttribute("href", "/app/deals/new");
    expect(screen.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", "/app");
  });
});

describe("open deal page", () => {
  it("opens a deal by id on its own page", async () => {
    const user = userEvent.setup();
    mount("/app");
    await user.type(screen.getByLabelText("Deal ID"), "deal-1");
    await user.click(screen.getByRole("button", { name: "Open deal" }));
    expect(await screen.findByRole("heading", { name: /deal-1/ })).toBeInTheDocument();
  });
});

describe("deal page", () => {
  it("loads once and lists legs with links to each leg page", async () => {
    const { client } = mount("/app/deals/deal-1", { view: viewOf([leg("ACTOR", 0), leg("ACTOR", 1, { settledTxHash: "0x" + "ab".repeat(32) })]) });
    expect(await screen.findByText("FUNDED")).toBeInTheDocument();
    expect(client.getView).toHaveBeenCalledTimes(1);
    expect(screen.getByText("42 QUSDC")).toBeInTheDocument();
    expect(screen.getByText("0.25 QUSDC")).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 legs settled/)).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: /Open leg/ });
    expect(links[0]).toHaveAttribute("href", "/app/deals/deal-1/legs/0");
    expect(links[1]).toHaveAttribute("href", "/app/deals/deal-1/legs/1");
  });

  it("shows the API error with a way back", async () => {
    mount("/app/deals/nope", { getView: vi.fn().mockRejectedValue(new ChartaApiError(404, "Deal not found")) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Deal not found");
    expect(screen.getByRole("link", { name: "Open another deal" })).toHaveAttribute("href", "/app");
  });
});

describe("new deal page", () => {
  it("creates the deal, funds it, and links to the deal page", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = mount("/app/deals/new");
    const box = screen.getByLabelText("Deal JSON");
    await user.clear(box);
    await user.click(box);
    await user.paste('{"dealId":"deal-1","expiresAt":1900000000,"legs":[]}');
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(client.createDeal).toHaveBeenCalledWith({ dealId: "deal-1", expiresAt: 1900000000, legs: [] }, expect.stringMatching(/^charta-/));
    expect(chainOps.fundDeal).toHaveBeenCalledWith(expect.objectContaining({ deal: created, signer }));
    expect(await screen.findByText(/0xfundtx/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Open deal" }).some((a) => a.getAttribute("href") === "/app/deals/deal-1")).toBe(true);
  });

  it("rejects invalid JSON without calling the API", async () => {
    const user = userEvent.setup();
    const { client } = mount("/app/deals/new");
    const box = screen.getByLabelText("Deal JSON");
    await user.clear(box);
    await user.click(box);
    await user.paste("{not json");
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid JSON/i);
    expect(client.createDeal).not.toHaveBeenCalled();
  });

  it("keeps the created deal so a failed fund can be retried", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = mount("/app/deals/new");
    chainOps.fundDeal.mockRejectedValueOnce(new Error("user rejected"));
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/user rejected/);
    await user.click(screen.getByRole("button", { name: "Retry fund" }));
    expect(chainOps.fundDeal).toHaveBeenCalledTimes(2);
    expect(client.createDeal).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/0xfundtx/)).toBeInTheDocument();
  });
});

describe("leg page", () => {
  const legPath = "/app/deals/deal-1/legs/0";

  it("shows the leg details and a way back to the deal", async () => {
    mount(legPath, { view: viewOf([leg("ACTOR")]) });
    expect(await screen.findByRole("heading", { name: /Leg 0/ })).toBeInTheDocument();
    expect(screen.getByText("42 QUSDC")).toBeInTheDocument();
    expect(screen.getByText("Item")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to deal" })).toHaveAttribute("href", "/app/deals/deal-1");
  });

  it("reports a leg the viewer cannot see", async () => {
    mount("/app/deals/deal-1/legs/5", { view: viewOf([leg("ACTOR")]) });
    expect(await screen.findByRole("alert")).toHaveTextContent(/leg 5/i);
  });

  it("lets the originator grant a mandate", async () => {
    const user = userEvent.setup();
    const { chainOps } = mount(legPath, { view: viewOf([leg("ORIGINATOR")]) });
    const holder = "0x" + "dd".repeat(20);
    await user.type(await screen.findByLabelText("Mandate holder"), holder);
    await user.click(screen.getByRole("button", { name: "Grant mandate" }));
    expect(chainOps.grantMandate).toHaveBeenCalledWith(expect.objectContaining({ signer, dealIdBytes32: "0x" + "11".repeat(32), holder, legIndex: 0, maxAmountBaseUnits: "42000000", expiresAt: 1900000000 }));
    expect(await screen.findByText(/0xmandatetx/)).toBeInTheDocument();
  });

  it("offers no mandate control to other roles", async () => {
    mount(legPath, { view: viewOf([leg("APPROVER")]) });
    await screen.findByRole("heading", { name: /Leg 0/ });
    expect(screen.queryByRole("button", { name: "Grant mandate" })).not.toBeInTheDocument();
  });

  it("approves a listed digest from the wallet", async () => {
    const user = userEvent.setup();
    const { chainOps } = mount(legPath, { view: viewOf([leg("APPROVER")]) });
    await user.click(await screen.findByRole("button", { name: /Approve transfer/ }));
    expect(chainOps.approveTransfer).toHaveBeenCalledWith(expect.objectContaining({ dealIdBytes32: "0x" + "11".repeat(32), legIndex: 0, transferDigest: D1, signer }));
    expect(await screen.findByText(/0xapprovedtx/)).toBeInTheDocument();
  });

  it("approves a digest typed in", async () => {
    const user = userEvent.setup();
    const { chainOps } = mount(legPath, { view: viewOf([leg("APPROVER", 0, { transferApprovals: [] })]) });
    const entered = "0x" + "ab".repeat(32);
    await user.type(await screen.findByLabelText("Transfer digest"), entered);
    await user.click(screen.getByRole("button", { name: "Approve entered digest" }));
    expect(chainOps.approveTransfer).toHaveBeenCalledWith(expect.objectContaining({ legIndex: 0, transferDigest: entered }));
  });

  it("offers no approve control to an actor", async () => {
    mount(legPath, { view: viewOf([leg("ACTOR")]) });
    await screen.findByRole("heading", { name: /Leg 0/ });
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
  });

  it("signs the claim, relays it, and says the payout is public", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = mount(legPath, { view: viewOf([leg("ACTOR")]) });
    await user.click(await screen.findByRole("button", { name: "Claim payout" }));
    const claim = { dealIdBytes32: "0x" + "11".repeat(32), legIndex: 0, stealthAddress: "0x" + "ee".repeat(20), amountBaseUnits: "42000000", salt: "0x" + "77".repeat(32), deadline: 1800003600 };
    expect(chainOps.signClaim).toHaveBeenCalledWith(expect.objectContaining({ signer, claim }));
    expect(client.relayClaim).toHaveBeenCalledWith("deal-1", { legIndex: 0, stealthAddress: claim.stealthAddress, amountBaseUnits: "42000000", salt: claim.salt, deadline: 1800003600, signature: "0xclaimsig" });
    expect(await screen.findByText(/0xclaimtx/)).toBeInTheDocument();
    expect(screen.getByText(/public on chain/i)).toBeInTheDocument();
  });

  it("hides claim on settled legs", async () => {
    mount(legPath, { view: viewOf([leg("ACTOR", 0, { settledTxHash: "0x" + "ab".repeat(32) })]) });
    await screen.findByRole("heading", { name: /Leg 0/ });
    expect(screen.queryByRole("button", { name: "Claim payout" })).not.toBeInTheDocument();
  });

  it("shows the receipt JSON", async () => {
    const user = userEvent.setup();
    const { client } = mount(legPath, { view: viewOf([leg("OBSERVER")]) });
    await user.click(await screen.findByRole("button", { name: "Show receipt" }));
    expect(client.getReceipt).toHaveBeenCalledWith("deal-1", 0);
    expect(within(await screen.findByTestId("receipt-json")).getByText(/"receiptId": "r-1"/)).toBeInTheDocument();
  });
});
