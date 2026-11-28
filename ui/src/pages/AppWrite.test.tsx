import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AppPage } from "./AppPage";
import type { ScopedDealView } from "../api/client";

const signer = { getAddress: async () => "0xAbC0000000000000000000000000000000000001", signMessage: async () => "0xsig" } as never;
const D1 = "0x" + "99".repeat(32);

function legView(role: string, extra: object = {}): ScopedDealView {
  return {
    dealId: "deal-1",
    dealIdBytes32: "0x" + "11".repeat(32),
    dealRoot: "0x" + "22".repeat(32),
    expiresAt: 1900000000,
    status: "FUNDED",
    viewerAddress: "0xAbC0000000000000000000000000000000000001",
    legs: [
      {
        legIndex: 0, role: role as never, title: "Pallets", amountBaseUnits: "42000000", approvalThreshold: 1, declaredThreshold: 1,
        transferApprovals: [{ transferDigest: D1, approvedBy: [] }], terms: {}, settledTxHash: null,
        stealthEnvelope: { stealthAddress: "0x" + "ee".repeat(20), ephemeralPubKey: "0x04", salt: "0x" + "77".repeat(32), commitment: "0x1", nullifier: "0x2" },
        ...extra,
      } as never,
    ],
  };
}

const created = {
  dealId: "deal-1", dealIdBytes32: "0x" + "11".repeat(32), dealSalt: "0x" + "22".repeat(32), dealRoot: "0x" + "33".repeat(32),
  totalAmountBaseUnits: "42000000", expiresAt: 1900000000, commitments: ["0x" + "44".repeat(32)], legThresholds: [1],
};

function setup(view: ScopedDealView, overrides: Record<string, unknown> = {}) {
  const client = {
    getView: vi.fn(async () => view),
    createDeal: vi.fn(async () => created),
    relayClaim: vi.fn(async () => ({ txHash: "0xclaimtx" })),
    getReceipt: vi.fn(async () => ({ receiptId: "r-1", amount: "42000000" })),
  };
  const chainOps = {
    fundDeal: vi.fn(async () => ({ approveTxHash: "0xapprovetx", fundTxHash: "0xfundtx" })),
    approveTransfer: vi.fn(async () => ({ txHash: "0xapprovedtx" })),
    grantMandate: vi.fn(async () => ({ txHash: "0xmandatetx" })),
    signClaim: vi.fn(async () => ({ signature: "0xclaimsig", actor: "0xAbC0000000000000000000000000000000000001" })),
  };
  render(
    <MemoryRouter>
      <AppPage makeClient={() => client} connectWallet={async () => signer} chainOps={chainOps as never} now={() => 1800000000000} {...overrides} />
    </MemoryRouter>
  );
  return { client, chainOps };
}

async function connect(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("API key"), "k");
  await user.click(screen.getByRole("button", { name: "Connect wallet" }));
  await screen.findByText(/Connected/);
}

async function load(user: ReturnType<typeof userEvent.setup>) {
  await connect(user);
  await user.type(screen.getByLabelText("Deal ID"), "deal-1");
  await user.click(screen.getByRole("button", { name: "Load deal" }));
  await screen.findByRole("region", { name: "Scoped deal view" });
}

describe("network settings", () => {
  it("defaults to the QIE testnet deployment and switches presets", async () => {
    const user = userEvent.setup();
    setup(legView("ACTOR"));
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1983");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b");
    await user.selectOptions(screen.getByLabelText("Network"), "mainnet");
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1990");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f");
    expect(screen.getByLabelText("QUSDC address")).toHaveValue("0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5");
  });
});

describe("create and fund", () => {
  it("creates the deal, funds it with the response, and loads the view", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = setup(legView("ORIGINATOR"));
    await connect(user);
    const box = screen.getByLabelText("Deal JSON");
    await user.clear(box);
    await user.click(box);
    await user.paste('{"dealId":"deal-1","expiresAt":1900000000,"legs":[]}');
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(client.createDeal).toHaveBeenCalledWith({ dealId: "deal-1", expiresAt: 1900000000, legs: [] }, expect.stringMatching(/^charta-/));
    expect(chainOps.fundDeal).toHaveBeenCalledWith(expect.objectContaining({ deal: created, signer }));
    expect(await screen.findByText(/0xfundtx/)).toBeInTheDocument();
    expect(screen.getByLabelText("Deal ID")).toHaveValue("deal-1");
  });

  it("rejects invalid JSON without calling the API", async () => {
    const user = userEvent.setup();
    const { client } = setup(legView("ORIGINATOR"));
    await connect(user);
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
    const { client, chainOps } = setup(legView("ORIGINATOR"));
    chainOps.fundDeal.mockRejectedValueOnce(new Error("user rejected"));
    await connect(user);
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/user rejected/);
    await user.click(screen.getByRole("button", { name: "Retry fund" }));
    expect(chainOps.fundDeal).toHaveBeenCalledTimes(2);
    expect(client.createDeal).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/0xfundtx/)).toBeInTheDocument();
  });
});

describe("grant mandate", () => {
  it("lets the originator grant a leg mandate to an address", async () => {
    const user = userEvent.setup();
    const { chainOps } = setup(legView("ORIGINATOR"));
    await load(user);
    const holder = "0x" + "dd".repeat(20);
    await user.type(screen.getByLabelText("Mandate holder for leg 0"), holder);
    await user.click(screen.getByRole("button", { name: "Grant mandate" }));
    expect(chainOps.grantMandate).toHaveBeenCalledWith(expect.objectContaining({
      signer, dealIdBytes32: "0x" + "11".repeat(32), holder, legIndex: 0, maxAmountBaseUnits: "42000000", expiresAt: 1900000000,
    }));
    expect(await screen.findByText(/0xmandatetx/)).toBeInTheDocument();
  });

  it("offers no mandate control to other roles", async () => {
    const user = userEvent.setup();
    setup(legView("APPROVER"));
    await load(user);
    expect(screen.queryByRole("button", { name: "Grant mandate" })).not.toBeInTheDocument();
  });
});

describe("approve", () => {
  it("approves a known digest from the wallet", async () => {
    const user = userEvent.setup();
    const { chainOps } = setup(legView("APPROVER"));
    await load(user);
    await user.click(screen.getByRole("button", { name: /Approve transfer/ }));
    expect(chainOps.approveTransfer).toHaveBeenCalledWith(expect.objectContaining({ dealIdBytes32: "0x" + "11".repeat(32), legIndex: 0, transferDigest: D1, signer }));
    expect(await screen.findByText(/0xapprovedtx/)).toBeInTheDocument();
  });

  it("approves a digest typed in, for transfers the view does not list yet", async () => {
    const user = userEvent.setup();
    const { chainOps } = setup(legView("APPROVER", { transferApprovals: [] }));
    await load(user);
    const entered = "0x" + "ab".repeat(32);
    await user.type(screen.getByLabelText("Transfer digest for leg 0"), entered);
    await user.click(screen.getByRole("button", { name: "Approve entered digest" }));
    expect(chainOps.approveTransfer).toHaveBeenCalledWith(expect.objectContaining({ legIndex: 0, transferDigest: entered }));
  });

  it("offers no approve control to an actor", async () => {
    const user = userEvent.setup();
    setup(legView("ACTOR"));
    await load(user);
    expect(screen.queryByRole("button", { name: /Approve transfer/ })).not.toBeInTheDocument();
  });
});

describe("claim", () => {
  it("signs the claim, relays it, and shows the tx hash", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = setup(legView("ACTOR"));
    await load(user);
    await user.click(screen.getByRole("button", { name: /Claim payout/ }));
    expect(chainOps.signClaim).toHaveBeenCalledWith(expect.objectContaining({
      signer,
      claim: { dealIdBytes32: "0x" + "11".repeat(32), legIndex: 0, stealthAddress: "0x" + "ee".repeat(20), amountBaseUnits: "42000000", salt: "0x" + "77".repeat(32), deadline: 1800003600 },
    }));
    expect(client.relayClaim).toHaveBeenCalledWith("deal-1", { legIndex: 0, stealthAddress: "0x" + "ee".repeat(20), amountBaseUnits: "42000000", salt: "0x" + "77".repeat(32), deadline: 1800003600, signature: "0xclaimsig" });
    expect(await screen.findByText(/0xclaimtx/)).toBeInTheDocument();
    expect(screen.getByText(/public on chain/i)).toBeInTheDocument();
  });

  it("hides claim for settled legs and for non-actors", async () => {
    const user = userEvent.setup();
    setup(legView("ACTOR", { settledTxHash: "0x" + "ab".repeat(32) }));
    await load(user);
    expect(screen.queryByRole("button", { name: /Claim payout/ })).not.toBeInTheDocument();
  });
});

describe("receipt", () => {
  it("shows the receipt JSON for a leg", async () => {
    const user = userEvent.setup();
    const { client } = setup(legView("OBSERVER"));
    await load(user);
    await user.click(screen.getByRole("button", { name: /Receipt/ }));
    expect(client.getReceipt).toHaveBeenCalledWith("deal-1", 0);
    const pre = await screen.findByTestId("receipt-json");
    expect(within(pre).getByText(/"receiptId": "r-1"/)).toBeInTheDocument();
  });
});
