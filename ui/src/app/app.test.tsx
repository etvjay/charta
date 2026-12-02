import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { AppLayout } from "./AppLayout";
import { SessionProvider } from "./session";
import { appChildren } from "./routes";
import { ChartaApiError, type ScopedDealView } from "../api/client";
import { fakeClaimReader } from "../test/claimFixtures";
import { CARD_CHAIN, OnChain } from "../test/chainFixtures";
import type { ChainConfig } from "../chain/vault";
import { getAddress, Interface, SigningKey, type Log } from "ethers";
import { NETWORKS } from "./networks";
import type { ClaimReader } from "../transfers/claims";
import type { NoteKey } from "../transfers/noteKey";
import { noteCommitment, type Note } from "../transfers/notes";
import { creatorNoteSecrets } from "../transfers/recovery";
import { VAULT_READ_ABI } from "../transfers/vaultRead";
import { formatCard } from "../transfers/card";

const ADDR = "0xabc0000000000000000000000000000000000001";
const signer = { getAddress: async () => ADDR, signMessage: async () => "0xsig" } as never;
const D1 = "0x" + "99".repeat(32);
/** A claim reader with no notes, so tests make no RPC calls. */
const noClaims = () => fakeClaimReader({ head: 0, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false }).reader;
/** Throwaway note key for these tests. It holds no funds. */
const NOTE_KEY: NoteKey = { privateKey: "0x" + "11".repeat(32), publicKey: new SigningKey("0x" + "11".repeat(32)).compressedPublicKey };
const OTHER = "0xdef0000000000000000000000000000000000002";
const DEPLOY_BLOCK = NETWORKS.testnet.deployBlock as number;
const vaultInterface = new Interface(VAULT_READ_ABI);
/** The DealFunded log the vault emits when it funds a deal. */
function fundedLog(dealId: string, originator: string, dealRoot: string, totalFunded: string, blockNumber: number): Log {
  const { topics, data } = vaultInterface.encodeEventLog("DealFunded", [dealId, originator, dealRoot, totalFunded, 1, 1900000000]);
  return { topics, data, blockNumber, transactionHash: "0x" + "ab".repeat(32) } as unknown as Log;
}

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

function mount(path: string, opts: { view?: ScopedDealView; connected?: boolean; transferOps?: unknown; noKey?: boolean; deals?: unknown[]; listFails?: boolean; getView?: ReturnType<typeof vi.fn>; connectWallet?: (id?: string) => Promise<never>; listWallets?: () => Promise<unknown[]>; noteKey?: NoteKey; notes?: Note[]; claimReader?: ClaimReader; signer?: unknown; address?: string; chain?: ChainConfig } = {}) {
  const client = {
    listDeals: opts.listFails ? vi.fn().mockRejectedValue(new ChartaApiError(0, "Could not reach the API")) : vi.fn(async () => ({ deals: opts.deals ?? [], total: (opts.deals ?? []).length })),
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
  const initial = opts.connected === false ? undefined : { baseUrl: "http://localhost:8080", apiKey: opts.noKey ? "" : "k", signer: (opts.signer ?? signer) as never, address: opts.address ?? ADDR, noteKey: opts.noteKey, notes: opts.notes };
  const router = createMemoryRouter(
    [{
      path: "/app",
      element: (
        <SessionProvider makeClient={() => client as never} connectWallet={opts.connectWallet ?? (async () => signer)} listWallets={opts.listWallets as never} chainOps={chainOps as never} makeClaimReader={opts.claimReader ? () => opts.claimReader as ClaimReader : noClaims} now={() => 1800000000000} initial={initial} transferOps={opts.transferOps as never}>
          {opts.chain && <OnChain chain={opts.chain} />}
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

describe("settings page", () => {
  it("defaults to testnet and switches presets", async () => {
    const user = userEvent.setup();
    mount("/app/settings", { connected: false });
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1983");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b");
    await user.selectOptions(screen.getByLabelText("Network"), "mainnet");
    expect(screen.getByLabelText("Chain ID")).toHaveValue("1990");
    expect(screen.getByLabelText("Vault address")).toHaveValue("0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f");
    expect(screen.getByLabelText("QUSDC address")).toHaveValue("0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5");
  });

  it("never writes the API key to storage and masks it", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(Storage.prototype, "setItem");
    mount("/app/settings", { connected: false });
    await user.type(screen.getByLabelText("API key (optional)"), "secret-key");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByLabelText("API key (optional)")).toHaveAttribute("type", "password");
    spy.mockRestore();
  });
});

describe("top bar", () => {
  it("asks a visitor to connect a wallet, with the button at the top right", () => {
    mount("/app", { connected: false });
    expect(screen.getByRole("heading", { name: "Connect your wallet" })).toBeInTheDocument();
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect wallet" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Deal ID")).not.toBeInTheDocument();
  });

  it("connects the wallet and shows the short address in place of the button", async () => {
    const user = userEvent.setup();
    mount("/app", { connected: false });
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await within(screen.getByRole("banner")).findByText(/0xabc0…0001/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect wallet" })).not.toBeInTheDocument();
  });

  it("lets the user pick when several wallets are installed", async () => {
    const user = userEvent.setup();
    const connectWallet = vi.fn(async () => signer);
    mount("/app", { connected: false, connectWallet: connectWallet as never, listWallets: async () => [{ id: "me.qiewallet", name: "QIE Wallet" }, { id: "keplr", name: "Keplr" }] });
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    await user.click(await screen.findByRole("button", { name: "Keplr" }));
    expect(connectWallet).toHaveBeenCalledWith("keplr");
    expect(await within(screen.getByRole("banner")).findByText(/0xabc0…0001/)).toBeInTheDocument();
  });

  it("copies the wallet address from the header", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    mount("/app");
    await user.click(screen.getByRole("button", { name: "Copy wallet address" }));
    expect(writeText).toHaveBeenCalledWith(ADDR);
    expect(await screen.findByRole("button", { name: "Address copied" })).toBeInTheDocument();
  });

  it("offers an Add network button that works before connecting", async () => {
    const user = userEvent.setup();
    const request = vi.fn(async () => null);
    mount("/app", { connected: false, listWallets: async () => [{ id: "keplr", name: "Keplr", provider: { request } }] });
    await user.click(screen.getByRole("button", { name: "Add network" }));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "wallet_addEthereumChain", params: [expect.objectContaining({ chainId: "0x7bf" })] }));
  });

  it("shows a wallet error", async () => {
    const user = userEvent.setup();
    mount("/app", { connected: false, connectWallet: async () => { throw new Error("QIE Wallet not found"); } });
    await user.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("QIE Wallet not found");
  });

  it("needs no API key once the wallet is connected", async () => {
    mount("/app", { noKey: true });
    expect(screen.queryByRole("heading", { name: "Add your API key" })).not.toBeInTheDocument();
    expect(await screen.findByLabelText("Deal ID")).toBeInTheDocument();
  });

  it("has only in-app navigation", () => {
    mount("/app");
    const nav = screen.getByRole("navigation", { name: "App" });
    expect(within(nav).getByRole("link", { name: "Deals" })).toHaveAttribute("href", "/app");
    expect(within(nav).getByRole("link", { name: "New deal" })).toHaveAttribute("href", "/app/deals/new");
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/app/settings");
    expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
  });

  it("switches the network preset and warns on mainnet", async () => {
    const user = userEvent.setup();
    mount("/app");
    await user.click(screen.getByRole("button", { name: "Mainnet" }));
    expect(screen.getByRole("button", { name: "Mainnet" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/moves real QUSDC/)).toBeInTheDocument();
  });
});

describe("deals page", () => {
  it("opens a deal by id on its own page", async () => {
    const user = userEvent.setup();
    mount("/app");
    await user.type(screen.getByLabelText("Deal ID"), "deal-1");
    await user.click(screen.getByRole("button", { name: "Open deal" }));
    expect(await screen.findByRole("heading", { name: /deal-1/ })).toBeInTheDocument();
  });

  it("lists the deals the API returns for the wallet", async () => {
    mount("/app", { deals: [{ dealId: "PO-9", status: "FUNDED", totalAmountBaseUnits: "42000000", expiresAt: 1900000000, createdAt: "2026-11-28" }] });
    const list = await screen.findByRole("list", { name: "Your deals" });
    expect(within(list).getByRole("link", { name: "PO-9" })).toHaveAttribute("href", "/app/deals/PO-9");
    expect(within(list).getByText(/FUNDED/)).toBeInTheDocument();
  });

  it("still works when the list cannot be loaded", async () => {
    mount("/app", { listFails: true });
    expect(await screen.findByText(/Could not reach/)).toBeInTheDocument();
    expect(screen.getByLabelText("Deal ID")).toBeInTheDocument();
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
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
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
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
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
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/user rejected/);
    await user.click(screen.getByRole("button", { name: "Retry fund" }));
    expect(chainOps.fundDeal).toHaveBeenCalledTimes(2);
    expect(client.createDeal).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/0xfundtx/)).toBeInTheDocument();
  });
});

describe("guide", () => {
  it("is in the nav and covers deals, businesses and confidential transfers", async () => {
    mount("/app/guide");
    expect(await screen.findByRole("heading", { name: "Guide" })).toBeInTheDocument();
    for (const name of ["Deals", "Businesses", "Confidential transfers"]) expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "App" })).getByRole("link", { name: "Guide" })).toHaveAttribute("href", "/app/guide");
  });
});

describe("new deal steps", () => {
  it("sends a direct visit to a later step back to the first", async () => {
    mount("/app/deals/new/review");
    expect(await screen.findByLabelText("Deal ID")).toBeInTheDocument();
    expect(screen.queryByLabelText("Review")).toBeNull();
  });

  it("walks the steps and goes back with the Back button", async () => {
    const user = userEvent.setup();
    mount("/app/deals/new");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByLabelText("Title")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Deal ID")).toBeInTheDocument();
  });
});

describe("new deal form", () => {
  const KEY = "0x04" + "ab".repeat(64);
  const SUP = "0x" + "11".repeat(20);
  const APP = "0x" + "22".repeat(20);

  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.type(screen.getByLabelText("Title"), "Pallets");
    await user.type(screen.getByLabelText("Supplier wallet"), SUP);
    await user.type(screen.getByLabelText("Supplier spending key"), KEY);
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42.5");
    await user.type(screen.getByLabelText("Approver wallets"), APP);
  }

  async function review(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Next" }));
  }

  it("builds the payload from the form fields", async () => {
    const user = userEvent.setup();
    const { client, chainOps } = mount("/app/deals/new");
    await fill(user);
    await review(user);
    expect(screen.getByLabelText("Review")).toHaveTextContent("Total 42.5 QUSDC");
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(client.createDeal).toHaveBeenCalledWith(
      expect.objectContaining({ legs: [expect.objectContaining({ title: "Pallets", actorAddress: SUP, amountBaseUnits: "42500000", approverAddresses: [APP] })] }),
      expect.stringMatching(/^charta-/)
    );
    expect(chainOps.fundDeal).toHaveBeenCalledTimes(1);
  });

  it("shows a field error and does not call the API", async () => {
    const user = userEvent.setup();
    const { client } = mount("/app/deals/new");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Leg 1: enter a title/);
    expect(screen.queryByRole("button", { name: "Create and fund" })).toBeNull();
    expect(client.createDeal).not.toHaveBeenCalled();
  });

  it("adds and removes legs", async () => {
    const user = userEvent.setup();
    mount("/app/deals/new");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Add leg" }));
    expect(screen.getAllByLabelText("Title")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Remove leg 2" }));
    expect(screen.getAllByLabelText("Title")).toHaveLength(1);
  });

  it("carries the form into the JSON editor", async () => {
    const user = userEvent.setup();
    mount("/app/deals/new");
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
    expect((screen.getByLabelText("Deal JSON") as HTMLTextAreaElement).value).toContain('"amountBaseUnits": "42500000"');
  });

  it("remembers the created deal in the deals list", async () => {
    const user = userEvent.setup();
    mount("/app/deals/new");
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    await screen.findByText(/0xfundtx/);
    await user.click(screen.getByRole("link", { name: "Deals" }));
    expect(within(await screen.findByRole("list", { name: "Your deals" })).getByRole("link", { name: "deal-1" })).toBeInTheDocument();
  });
});

describe("wallet network", () => {
  it("warns when the wallet is on another chain and switches it", async () => {
    const user = userEvent.setup();
    const send = vi.fn(async (_m: string, _p: unknown[]) => null);
    let chainId = 1n;
    const provider = {
      send: async (m: string, p: unknown[]) => {
        if (m === "eth_chainId") return "0x" + chainId.toString(16);
        if (m === "wallet_switchEthereumChain") chainId = 1983n;
        return send(m, p);
      },
    };
    const wrongSigner = { ...(signer as object), provider } as never;
    const client = { listDeals: vi.fn(async () => ({ deals: [], total: 0 })), getView: vi.fn(), createDeal: vi.fn(), relayClaim: vi.fn(), getReceipt: vi.fn() };
    const router = createMemoryRouter(
      [{ path: "/app", element: (<SessionProvider makeClient={() => client as never} initial={{ baseUrl: "http://x", apiKey: "k", signer: wrongSigner, address: ADDR }}><AppLayout /></SessionProvider>), children: appChildren }],
      { initialEntries: ["/app"] }
    );
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("status")).toHaveTextContent(/chain 1/);
    await user.click(screen.getByRole("button", { name: "Switch wallet network" }));
    expect(send).toHaveBeenCalledWith("wallet_switchEthereumChain", [{ chainId: "0x7bf" }]);
    await vi.waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });
});

describe("network toggle and the wallet", () => {
  it("asks the wallet to move to the network picked at the top", async () => {
    const user = userEvent.setup();
    const send = vi.fn(async (m: string, _p: unknown[]) => (m === "eth_chainId" ? "0x7bf" : null));
    const signerOn = { ...(signer as object), provider: { send } } as never;
    const client = { listDeals: vi.fn(async () => ({ deals: [], total: 0 })), getView: vi.fn(), createDeal: vi.fn(), relayClaim: vi.fn(), getReceipt: vi.fn() };
    const router = createMemoryRouter(
      [{ path: "/app", element: (<SessionProvider makeClient={() => client as never} initial={{ baseUrl: "http://x", apiKey: "k", signer: signerOn, address: ADDR }}><AppLayout /></SessionProvider>), children: appChildren }],
      { initialEntries: ["/app"] }
    );
    render(<RouterProvider router={router} />);
    await user.click(screen.getByRole("button", { name: "Mainnet" }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("wallet_switchEthereumChain", [{ chainId: "0x7c6" }]));
  });
});

describe("transfers page", () => {
  const NOTE = { dealId: "0x" + "12".repeat(32), legIndex: 0, stealthAddress: ADDR, amountBaseUnits: "42000000", salt: "111", secret: "222" };
  const ops = () => ({
    createConfidentialDeal: vi.fn(async () => ({ note: NOTE, dealId: NOTE.dealId, txHashes: ["0xfundtx2"] })),
    splitNote: vi.fn(async () => ({ sent: { ...NOTE, amountBaseUnits: "10000000", salt: "333" }, change: { ...NOTE, amountBaseUnits: "32000000", salt: "444" }, txHash: "0xsplittx", approveTxHash: "0xapprtx" })),
    withdrawNote: vi.fn(async () => ({ txHash: "0xwithdrawtx", approveTxHash: "0xwapprtx" })),
    mintTestQusdc: vi.fn(async () => ({ txHash: "0xminttx" })),
    grantRecipientMandate: vi.fn(async () => ({ txHash: "0xgranttx" })),
    revokeRecipientMandate: vi.fn(async () => ({ txHash: "0xrevoketx" })),
  });
  const signerWithSig = { getAddress: async () => ADDR, signMessage: async () => "0x" + "ab".repeat(65) };
  /** A recipient's card: a wallet and its note key. Throwaway keys, holding nothing. */
  const RECIPIENT = "0x" + "55".repeat(20);
  const RECIPIENT_CARD = formatCard(RECIPIENT, new SigningKey("0x" + "22".repeat(32)).compressedPublicKey);

  it("is in the app nav and explains the limits", async () => {
    mount("/app/transfers/all", { transferOps: ops() });
    expect(within(screen.getByRole("navigation", { name: "App" })).getByRole("link", { name: "Transfers" })).toHaveAttribute("href", "/app/transfers");
    expect(screen.getByText(/only the wallet that created a deal can send from it/i)).toBeInTheDocument();
  });

  it("funds a deal and lists the note it creates", async () => {
    const user = userEvent.setup();
    const o = ops();
    mount("/app/transfers/all", { transferOps: o, noteKey: NOTE_KEY });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    expect(o.createConfidentialDeal).toHaveBeenCalledWith(expect.objectContaining({ amountBaseUnits: "42000000", expiresAt: 1800000000 + 7 * 86400, noteKeyPrivateKey: NOTE_KEY.privateKey }));
    const list = await screen.findByRole("list", { name: "Your notes" });
    expect(within(list).getByText("42 QUSDC")).toBeInTheDocument();
    expect(await screen.findByText("0xfundtx2")).toBeInTheDocument();
  });

  it("needs a note key to fund a deal", async () => {
    const user = userEvent.setup();
    const o = ops();
    mount("/app/transfers/all", { transferOps: o });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/note key first/i);
    expect(o.createConfidentialDeal).not.toHaveBeenCalled();
  });

  it("refuses to fund with a wallet that signs the note message differently", async () => {
    const user = userEvent.setup();
    const o = ops();
    let calls = 0;
    const flaky = { getAddress: async () => OTHER, signMessage: async () => "0x" + (++calls).toString(16).padStart(130, "0") };
    mount("/app/transfers/all", { transferOps: o, noteKey: NOTE_KEY, signer: flaky, address: OTHER });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/signs differently each time/);
    expect(o.createConfidentialDeal).not.toHaveBeenCalled();
  });

  it("recovers the first note of a deal made with this note key after a reload", async () => {
    const dealId = "0x" + "31".repeat(32);
    const commitment = noteCommitment({ dealId, legIndex: 0, stealthAddress: getAddress(ADDR), amountBaseUnits: "42000000", ...creatorNoteSecrets(NOTE_KEY.privateKey, dealId) });
    const reader = fakeClaimReader({ head: DEPLOY_BLOCK + 20, logs: [fundedLog(dealId, ADDR, commitment, "42000000", DEPLOY_BLOCK + 5)], failFrom: new Set(), active: new Set([commitment]), spent: new Set(), revoked: false }).reader;
    mount("/app/transfers/all", { noteKey: NOTE_KEY, claimReader: reader });
    const list = await screen.findByRole("list", { name: "Your notes" });
    expect(within(list).getByText("42 QUSDC")).toBeInTheDocument();
  });

  it("warns that deals made before the change cannot be recovered", async () => {
    const reader = fakeClaimReader({ head: DEPLOY_BLOCK + 20, logs: [fundedLog("0x" + "32".repeat(32), ADDR, "0x" + "ee".repeat(32), "9000000", DEPLOY_BLOCK + 5)], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false }).reader;
    mount("/app/transfers/all", { noteKey: NOTE_KEY, claimReader: reader });
    expect(await screen.findByText(/cannot be recovered after a reload/)).toBeInTheDocument();
  });

  it("mints test QUSDC on testnet and shows the transaction", async () => {
    const user = userEvent.setup();
    const o = ops();
    mount("/app/transfers/all", { transferOps: o });
    await user.click(screen.getByRole("button", { name: "Get 100 test QUSDC" }));
    expect(o.mintTestQusdc).toHaveBeenCalledWith(expect.objectContaining({ amountBaseUnits: "100000000" }));
    expect(await screen.findByText("0xminttx")).toBeInTheDocument();
  });

  it("rejects a zero amount without sending", async () => {
    const user = userEvent.setup();
    const o = ops();
    mount("/app/transfers/all", { transferOps: o });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "0");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/above zero/);
    expect(o.createConfidentialDeal).not.toHaveBeenCalled();
  });

  it("needs a note key before splitting", async () => {
    const user = userEvent.setup();
    const o = ops();
    mount("/app/transfers/all", { transferOps: o, notes: [NOTE], chain: CARD_CHAIN });
    await user.type(screen.getByLabelText("Amount to send (QUSDC)"), "10");
    await user.type(screen.getByLabelText("Recipient card"), RECIPIENT_CARD);
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/note key first/i);
    expect(o.splitNote).not.toHaveBeenCalled();
  });

  it("derives a note key, sends a note to a card, and shows no plaintext handoff", async () => {
    const user = userEvent.setup();
    const o = ops();
    // The sender's own deal, so the creator check passes. The send needs the scan that runs on connect.
    const sendReader = fakeClaimReader({ head: 0, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false, deal: { originator: ADDR } }).reader;
    const router = createMemoryRouter(
      [{ path: "/app", element: (<SessionProvider makeClient={() => ({ listDeals: async () => ({ deals: [], total: 0 }) }) as never} makeClaimReader={() => sendReader} transferOps={o as never} now={() => 1800000000000} initial={{ baseUrl: "http://x", apiKey: "", signer: signerWithSig as never, address: ADDR }}><OnChain chain={CARD_CHAIN} /><AppLayout /></SessionProvider>), children: appChildren }],
      { initialEntries: ["/app/transfers/all"] }
    );
    render(<RouterProvider router={router} />);
    await user.click(screen.getByRole("button", { name: "Create note key" }));
    expect(await screen.findByRole("button", { name: "Copy card" })).toBeInTheDocument();
    expect(await screen.findByText("No notes for you yet.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    await screen.findByRole("list", { name: "Your notes" });
    await user.type(screen.getByLabelText("Amount to send (QUSDC)"), "10");
    await user.type(screen.getByLabelText("Recipient card"), RECIPIENT_CARD);
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    await vi.waitFor(() => expect(o.splitNote).toHaveBeenCalled());
    expect(o.grantRecipientMandate).toHaveBeenCalledWith(expect.objectContaining({ wallet: getAddress(RECIPIENT), dealId: NOTE.dealId }));
    expect(o.splitNote).toHaveBeenCalledWith(expect.objectContaining({ sendAmountBaseUnits: "10000000", recipientAddress: getAddress(RECIPIENT), note: NOTE }));
    expect(screen.queryByTestId("handoff-note")).toBeNull();
    expect(within(screen.getByRole("list", { name: "Your notes" })).getByText("32 QUSDC")).toBeInTheDocument();
  });
});

describe("withdraw note", () => {
  const NOTE = { dealId: "0x" + "12".repeat(32), legIndex: 0, stealthAddress: ADDR, amountBaseUnits: "42000000", salt: "111", secret: "222" };
  it("warns that the amount and address become public, withdraws, and removes the note", async () => {
    const user = userEvent.setup();
    const o = {
      createConfidentialDeal: vi.fn(async () => ({ note: NOTE, dealId: NOTE.dealId, txHashes: ["0xfundtx2"] })),
      splitNote: vi.fn(),
      withdrawNote: vi.fn(async () => ({ txHash: "0xwithdrawtx", approveTxHash: "0xwapprtx" })),
    };
    mount("/app/transfers/all", { transferOps: o, noteKey: NOTE_KEY });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    const list = await screen.findByRole("list", { name: "Your notes" });
    expect(within(list).getByText(/amount and the address become public/i)).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: "Withdraw to tokens" }));
    expect(o.withdrawNote).toHaveBeenCalledWith(expect.objectContaining({ note: NOTE }));
    expect(await screen.findByText("0xwithdrawtx")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole("list", { name: "Your notes" })).not.toBeInTheDocument());
  });

  it("keeps the note when the withdrawal fails", async () => {
    const user = userEvent.setup();
    const o = {
      createConfidentialDeal: vi.fn(async () => ({ note: NOTE, dealId: NOTE.dealId, txHashes: ["0xf"] })),
      splitNote: vi.fn(),
      withdrawNote: vi.fn(async () => { throw new Error("mandate cap too low"); }),
    };
    mount("/app/transfers/all", { transferOps: o, noteKey: NOTE_KEY });
    await user.type(screen.getByLabelText("Amount (QUSDC)"), "42");
    await user.click(screen.getByRole("button", { name: "Fund the deal" }));
    await user.click(within(await screen.findByRole("list", { name: "Your notes" })).getByRole("button", { name: "Withdraw to tokens" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/mandate cap too low/);
    expect(screen.getByRole("list", { name: "Your notes" })).toBeInTheDocument();
  });
});

describe("explorer links", () => {
  it("links the funding tx to the explorer for the selected network", async () => {
    const user = userEvent.setup();
    mount("/app/deals/new");
    await user.click(screen.getByRole("button", { name: "Edit as JSON" }));
    await user.click(screen.getByRole("button", { name: "Create and fund" }));
    expect(await screen.findByRole("link", { name: "0xfundtx" })).toHaveAttribute("href", "https://testnet.qie.digital/tx/0xfundtx");
    expect(screen.getByRole("button", { name: "Copy funding transaction" })).toBeInTheDocument();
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
