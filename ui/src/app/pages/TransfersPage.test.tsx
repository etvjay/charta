import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SigningKey } from "ethers";
import { SessionProvider, useSession } from "../session";
import { TransfersPage } from "./TransfersPage";
import { formatCard } from "../../transfers/card";
import { SEND_REASONS, recordSend, resetSendRecords } from "../../transfers/recipients";
import { noteCommitment, type Note } from "../../transfers/notes";
import { NETWORKS } from "../networks";
import type { ChainConfig } from "../../chain/vault";
import { DEAL_ID, NOTE_PK, NOTE_PUB, NOW, OTHER_WALLET, WALLET, fakeClaimReader, grantLog, noteLog, payloadFor, type FakeVault } from "../../test/claimFixtures";

vi.mock("../../transfers/prove", () => ({ zkFilesAvailable: async () => true }));

beforeEach(() => resetSendRecords());

/** The testnet deploy block, where the page starts its scan. */
const DEPLOY_BLOCK = 10_029_419;
const signer = { getAddress: async () => WALLET, signMessage: async () => "0xsig" } as never;
const noteKey = { privateKey: NOTE_PK, publicKey: NOTE_PUB };
/** The recipient's note key, and the sent and change notes a split returns. Throwaway keys and amounts. */
const RECIPIENT_KEY = new SigningKey("0x" + "22".repeat(32)).compressedPublicKey;
const SENT = payloadFor({ stealthAddress: OTHER_WALLET, amountBaseUnits: "1000000", salt: "333" });
const CHANGE = payloadFor({ amountBaseUnits: "5000000", salt: "444" });
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

function vaultWith(over: Partial<FakeVault>): FakeVault {
  return { head: DEPLOY_BLOCK + 1000, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false, ...over };
}

/** Stand-ins for the transfer operations. A test overrides the ones it checks. */
function makeOps(over: Record<string, unknown> = {}) {
  return {
    createConfidentialDeal: vi.fn(),
    splitNote: vi.fn(async () => ({ sent: SENT, change: CHANGE, txHash: "0xsplittx", approveTxHash: "0xapprtx" })),
    withdrawNote: vi.fn(async () => ({ txHash: "0xclaimtx", approveTxHash: "0xapprovetx" })),
    mintTestQusdc: vi.fn(),
    grantRecipientMandate: vi.fn(async () => ({ txHash: "0xgranttx" })),
    revokeRecipientMandate: vi.fn(async () => ({ txHash: "0xrevoketx" })),
    publishNoteKey: vi.fn(async () => ({ txHash: "0xpubtx" })),
    ...over,
  };
}

/** Sets the session's chain once the page is mounted, for tests that need another network. */
function OnChain({ chain }: { chain: ChainConfig }) {
  const s = useSession();
  useEffect(() => s.setChain(chain), [chain]);
  return null;
}

function renderPage(vault: FakeVault, transferOps = makeOps(), notes?: Note[], chain?: ChainConfig) {
  const fake = fakeClaimReader(vault);
  render(
    <SessionProvider
      initial={{ baseUrl: "http://localhost:8080", apiKey: "k", signer, address: WALLET, noteKey, notes }}
      makeClaimReader={() => fake.reader}
      transferOps={transferOps as never}
      now={() => NOW * 1000}
    >
      {chain && <OnChain chain={chain} />}
      <TransfersPage />
    </SessionProvider>
  );
  return transferOps;
}

/** Waits for the first scan to finish, then types an amount and a recipient card. */
async function typeSend(card: string, amount = "1") {
  const user = userEvent.setup();
  await screen.findByText("No notes for you yet.");
  await waitFor(() => expect(screen.queryByText(/Checking the chain/)).toBeNull());
  await user.type(screen.getByLabelText("Amount to send (QUSDC)"), amount);
  await user.type(screen.getByLabelText("Recipient card"), card);
  return user;
}

describe("TransfersPage: notes for you", () => {
  it("offers a claim for a live note and claims it with that note", async () => {
    const note = payloadFor();
    const ops = renderPage(vaultWith({ logs: [await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]) }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Claim" }));
    await waitFor(() =>
      expect(ops.withdrawNote).toHaveBeenCalledWith(expect.objectContaining({ note: expect.objectContaining({ dealId: DEAL_ID, salt: "111", secret: "222" }) }))
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Claim" })).toBeNull());
  });

  it("shows the reason and no claim while the grant is revoked", async () => {
    const note = payloadFor();
    renderPage(vaultWith({ logs: [await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]), revoked: true }));
    await screen.findByText("The sender revoked your right to claim. Ask them to grant it again.");
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("shows a notice when a block range could not be read", async () => {
    renderPage(vaultWith({ failFrom: new Set([DEPLOY_BLOCK]) }));
    await screen.findByText("Some blocks could not be read. Refresh to try again.");
  });

  it("does not list a note sent to another wallet", async () => {
    const other = payloadFor({ stealthAddress: OTHER_WALLET });
    renderPage(vaultWith({ logs: [await noteLog(other, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(other)]) }));
    await screen.findByText("No notes for you yet.");
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.queryByText("Switch to the wallet this note was sent to.")).toBeNull();
  });

  it("does not list your own change note under Notes for you", async () => {
    renderPage(vaultWith({ logs: [await noteLog(CHANGE, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(CHANGE)]) }), makeOps(), [CHANGE]);
    await screen.findByText("No notes for you yet.");
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("drops a scan that finishes after the wallet changed", async () => {
    const note = payloadFor();
    const fake = fakeClaimReader(vaultWith({ logs: [await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]) }));
    let releaseFirstHead!: (head: number) => void;
    const firstHead = new Promise<number>((resolve) => (releaseFirstHead = resolve));
    // The first scan waits on this read. Later scans get the head at once.
    const head = vi.fn().mockImplementationOnce(() => firstHead).mockImplementation(async () => DEPLOY_BLOCK + 1000);
    const otherSigner = { getAddress: async () => OTHER_WALLET, signMessage: async () => "0xsig" } as never;
    function SwitchWallet() {
      const s = useSession();
      return (
        <button type="button" onClick={() => void s.connect()}>
          Switch wallet
        </button>
      );
    }
    render(
      <SessionProvider
        initial={{ baseUrl: "http://localhost:8080", apiKey: "k", signer, address: WALLET, noteKey }}
        makeClaimReader={() => ({ ...fake.reader, head })}
        connectWallet={async () => otherSigner}
        transferOps={makeOps() as never}
        now={() => NOW * 1000}
      >
        <SwitchWallet />
        <TransfersPage />
      </SessionProvider>
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Switch wallet" }));
    await screen.findByText("No notes for you yet.");
    await act(async () => {
      releaseFirstHead(DEPLOY_BLOCK + 1000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.getByText("No notes for you yet.")).toBeInTheDocument();
  });
});

describe("TransfersPage: publishing the note key", () => {
  it("publishes this wallet's note key and says so", async () => {
    const ops = renderPage(vaultWith({}));
    await userEvent.setup().click(await screen.findByRole("button", { name: "Publish note key" }));
    await waitFor(() =>
      expect(ops.publishNoteKey).toHaveBeenCalledWith(expect.objectContaining({ wallet: WALLET, noteKey, config: expect.objectContaining({ chainId: 1983 }) }))
    );
    expect(await screen.findByText("Published. Senders can now find this wallet with your note key.")).toBeInTheDocument();
  });

  it("disables publishing, with the reason, on a network with no registry", async () => {
    renderPage(vaultWith({}), makeOps(), undefined, NETWORKS.mainnet);
    const button = await screen.findByRole("button", { name: "Publish note key" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText("Publishing is not available on this network yet. Senders use your card.")).toBeInTheDocument();
  });
});

describe("TransfersPage: sending to a card", () => {
  it("shows your card with your wallet and your note key", async () => {
    renderPage(vaultWith({}));
    expect(await screen.findByText(formatCard(WALLET, NOTE_PUB))).toBeInTheDocument();
  });

  it("refuses something that is not a card, and sends nothing", async () => {
    const ops = renderPage(vaultWith({}), makeOps(), [payloadFor()]);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Recipient card"), addr(0x55));
    expect(await screen.findByText("That is not a Charta card.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm and send" })).toBeNull();
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
  });

  it("grants the recipient before the split, then sends the note with no plaintext handoff", async () => {
    const order: string[] = [];
    const ops = makeOps({
      grantRecipientMandate: vi.fn(async () => {
        order.push("grant");
        return { txHash: "0xgranttx" };
      }),
      splitNote: vi.fn(async () => {
        order.push("split");
        return { sent: SENT, change: CHANGE, txHash: "0xsplittx", approveTxHash: "0xapprtx" };
      }),
    });
    renderPage(vaultWith({}), ops, [payloadFor()]);
    const user = await typeSend(formatCard(OTHER_WALLET, RECIPIENT_KEY));
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    await waitFor(() => expect(ops.splitNote).toHaveBeenCalled());
    expect(order).toEqual(["grant", "split"]);
    expect(ops.grantRecipientMandate).toHaveBeenCalledWith(expect.objectContaining({ wallet: OTHER_WALLET, dealId: DEAL_ID, legIndex: 0 }));
    expect(ops.splitNote).toHaveBeenCalledWith(expect.objectContaining({ recipientAddress: OTHER_WALLET, recipientNoteKey: RECIPIENT_KEY, sendAmountBaseUnits: "1000000" }));
    expect(await screen.findByText("0xsplittx")).toBeInTheDocument();
    expect(screen.queryByTestId("handoff-note")).toBeNull();
  });

  it("sends nothing when the chain refuses the send", async () => {
    const ops = makeOps();
    renderPage(vaultWith({ deal: { cancelled: true } }), ops, [payloadFor()]);
    const user = await typeSend(formatCard(OTHER_WALLET, RECIPIENT_KEY));
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_REASONS.cancelled);
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("lists the live recipients at the limit, and sends nothing", async () => {
    const grants = Array.from({ length: 15 }, (_, i) => grantLog(addr(0x1000 + i), DEPLOY_BLOCK + 100 + i));
    const ops = makeOps();
    const vault = vaultWith({ logs: grants, mandates: { [OTHER_WALLET.toLowerCase()]: { legMask: 0n, maxAmount: 0n, expiresAt: 0n } } });
    renderPage(vault, ops, [payloadFor()]);
    const user = await typeSend(formatCard(OTHER_WALLET, RECIPIENT_KEY));
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_REASONS.limit);
    const region = await screen.findByRole("region", { name: "Recipients on this deal" });
    expect(within(region).getAllByRole("listitem")).toHaveLength(15);
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("offers Revoke only for a recipient whose notes are all claimed, and revokes that one", async () => {
    const claimed = "0x" + "c1".repeat(32);
    const waiting = "0x" + "c2".repeat(32);
    recordSend(DEAL_ID, addr(0x1000), claimed);
    recordSend(DEAL_ID, addr(0x1001), waiting);
    const grants = Array.from({ length: 15 }, (_, i) => grantLog(addr(0x1000 + i), DEPLOY_BLOCK + 100 + i));
    const mandates = { [OTHER_WALLET.toLowerCase()]: { legMask: 0n, maxAmount: 0n, expiresAt: 0n } };
    const ops = makeOps();
    renderPage(vaultWith({ logs: grants, active: new Set([waiting]), mandates }), ops, [payloadFor()]);
    const user = await typeSend(formatCard(OTHER_WALLET, RECIPIENT_KEY));
    await user.click(screen.getByRole("button", { name: "Confirm and send" }));
    const region = await screen.findByRole("region", { name: "Recipients on this deal" });
    const revoke = within(region).getAllByRole("button", { name: "Revoke" });
    expect(revoke).toHaveLength(1);
    await user.click(revoke[0]);
    await waitFor(() => expect(ops.revokeRecipientMandate).toHaveBeenCalledWith(expect.objectContaining({ dealId: DEAL_ID, wallet: addr(0x1000) })));
    expect(ops.splitNote).not.toHaveBeenCalled();
  });
});
