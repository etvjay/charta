import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SigningKey } from "ethers";
import { SessionProvider, useSession } from "../session";
import { TransfersPage } from "./TransfersPage";
import { formatCard } from "../../transfers/card";
import { SEND_REASONS, recordSend, resetSendRecords } from "../../transfers/recipients";
import { noteCommitment, type Note } from "../../transfers/notes";
import type { ChainConfig } from "../../chain/vault";
import { CARD_CHAIN, OnChain } from "../../test/chainFixtures";
import { DEAL_ID, NOTE_PK, NOTE_PUB, NOW, OTHER_WALLET, WALLET, fakeClaimReader, fundedLog, grantLog, noteLog, payloadFor, type FakeVault } from "../../test/claimFixtures";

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
  return { head: DEPLOY_BLOCK + 1000, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false, checkedKeys: [], ...over };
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
    /** No wallet is published for a key unless a test says so. */
    walletForKey: vi.fn(async () => null),
    noteKeyFor: vi.fn(async () => null),
    ...over,
  };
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

/** Waits for the first scan to finish, then types an amount and a recipient note key. */
async function typeKey(key: string, amount = "1") {
  const user = userEvent.setup();
  await screen.findByText("No notes for you yet.");
  await waitFor(() => expect(screen.queryByText(/Checking the chain/)).toBeNull());
  await user.type(screen.getByLabelText("Amount to send (QUSDC)"), amount);
  await user.type(screen.getByLabelText("Recipient wallet or note key"), key);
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

  it("moves your own change note to Your notes after a reload, not to Notes for you", async () => {
    renderPage(vaultWith({ logs: [fundedLog(WALLET, DEPLOY_BLOCK + 100), await noteLog(CHANGE, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(CHANGE)]) }));
    const yours = await screen.findByRole("list", { name: "Your notes" });
    expect(within(yours).getByText("5 QUSDC")).toBeInTheDocument();
    expect(within(yours).getByRole("button", { name: "Withdraw to tokens" })).toBeInTheDocument();
    expect(screen.getByText("No notes for you yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("keeps a note for you on another wallet's deal under Notes for you", async () => {
    const note = payloadFor();
    renderPage(
      vaultWith({ deal: { originator: OTHER_WALLET }, logs: [fundedLog(OTHER_WALLET, DEPLOY_BLOCK + 100), await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]) })
    );
    expect(await screen.findByRole("button", { name: "Claim" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Your notes" })).toBeNull();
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
    // The first wallet's note key is not carried over to the new wallet.
    await screen.findByText("Create your note key to see notes sent to you.");
    await act(async () => {
      releaseFirstHead(DEPLOY_BLOCK + 1000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.getByText("Create your note key to see notes sent to you.")).toBeInTheDocument();
  });
});

describe("TransfersPage: publishing the note key", () => {
  it("publishes this wallet's note key and says so", async () => {
    const ops = renderPage(vaultWith({}));
    const button = await screen.findByRole("button", { name: "Publish note key" });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.setup().click(button);
    await waitFor(() =>
      expect(ops.publishNoteKey).toHaveBeenCalledWith(expect.objectContaining({ wallet: WALLET, noteKey, config: expect.objectContaining({ chainId: 1983 }) }))
    );
    expect(await screen.findByText("Published. Senders can now find this wallet with your note key.")).toBeInTheDocument();
  });

  it("disables publishing, with the reason, on a network with no registry", async () => {
    renderPage(vaultWith({}), makeOps(), undefined, CARD_CHAIN);
    const button = await screen.findByRole("button", { name: "Publish note key" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText("Publishing is not available on this network yet. Senders use your card.")).toBeInTheDocument();
  });

  it("shows your note key, not a card, where the registry is on", async () => {
    renderPage(vaultWith({}));
    expect(await screen.findByText(NOTE_PUB)).toBeInTheDocument();
    expect(screen.queryByText(formatCard(WALLET, NOTE_PUB))).toBeNull();
  });

  it("shows your wallet next to your note key, where the registry is on", async () => {
    renderPage(vaultWith({}));
    const key = await screen.findByText(NOTE_PUB);
    expect(key.closest("p")).toHaveTextContent(WALLET);
  });
});

describe("TransfersPage: sending by note key", () => {
  it("shows the note key field, not the card field, where the registry is on", async () => {
    renderPage(vaultWith({}), makeOps(), [payloadFor()]);
    expect(await screen.findByLabelText("Recipient wallet or note key")).toBeInTheDocument();
    expect(screen.queryByLabelText("Recipient card")).toBeNull();
  });

  it.each([
    ["an uncompressed key", "0x04" + "ab".repeat(64)],
    ["a short key", RECIPIENT_KEY.slice(0, 40)],
    ["a key without 0x", RECIPIENT_KEY.slice(2)],
  ])("refuses %s before any chain call, and sends nothing", async (_name, key) => {
    const ops = renderPage(vaultWith({}), makeOps(), [payloadFor()]);
    await typeKey(key);
    expect(await screen.findByRole("alert")).toHaveTextContent("Paste the 33-byte note key, starting 0x02 or 0x03.");
    expect(ops.walletForKey).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Confirm and send" })).toBeNull();
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("says no wallet is published when the registry has none for the key", async () => {
    const ops = renderPage(vaultWith({}), makeOps(), [payloadFor()]);
    await typeKey(RECIPIENT_KEY);
    expect(await screen.findByRole("alert")).toHaveTextContent("No wallet is published for this key. Ask the recipient to publish their key first.");
    expect(ops.walletForKey).toHaveBeenCalledWith(expect.objectContaining({ publicKey: RECIPIENT_KEY, config: expect.objectContaining({ chainId: 1983 }) }));
    expect(screen.queryByRole("button", { name: "Confirm and send" })).toBeNull();
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
  });

  it("sends to a wallet address alone, using the note key that wallet published", async () => {
    const ops = makeOps({ noteKeyFor: vi.fn(async () => RECIPIENT_KEY) });
    renderPage(vaultWith({}), ops, [payloadFor()]);
    await typeKey(OTHER_WALLET);
    expect(await screen.findByText(/using the note key it published/)).toBeInTheDocument();
    expect(ops.noteKeyFor).toHaveBeenCalledWith(expect.objectContaining({ wallet: OTHER_WALLET }));
    expect(screen.getByRole("button", { name: "Confirm and send" })).toBeInTheDocument();
  });

  it("tells the sender when a wallet has published no note key", async () => {
    renderPage(vaultWith({}), makeOps(), [payloadFor()]);
    await typeKey(OTHER_WALLET);
    expect(await screen.findByRole("alert")).toHaveTextContent("has not published a note key yet");
    expect(screen.queryByRole("button", { name: "Confirm and send" })).toBeNull();
  });

  it("says the registry could not be read when the lookup fails", async () => {
    const ops = makeOps({
      walletForKey: vi.fn(async () => {
        throw new Error("rpc down");
      }),
    });
    renderPage(vaultWith({}), ops, [payloadFor()]);
    await typeKey(RECIPIENT_KEY);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not read the note key registry. Try again.");
    expect(screen.queryByText(/No wallet is published/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm and send" })).toBeNull();
  });

  it("shows the published wallet, and waits for Confirm before granting or splitting", async () => {
    const ops = makeOps({ walletForKey: vi.fn(async () => OTHER_WALLET) });
    renderPage(vaultWith({}), ops, [payloadFor()]);
    await typeKey(RECIPIENT_KEY);
    expect(await screen.findByText(/using the note key it published/)).toBeInTheDocument();
    expect(screen.getByText(OTHER_WALLET)).toBeInTheDocument();
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("grants the published wallet before the split, once Confirm is clicked", async () => {
    const order: string[] = [];
    const ops = makeOps({
      walletForKey: vi.fn(async () => OTHER_WALLET),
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
    const user = await typeKey(RECIPIENT_KEY);
    await user.click(await screen.findByRole("button", { name: "Confirm and send" }));
    await waitFor(() => expect(ops.splitNote).toHaveBeenCalled());
    expect(order).toEqual(["grant", "split"]);
    expect(ops.grantRecipientMandate).toHaveBeenCalledWith(expect.objectContaining({ wallet: OTHER_WALLET, dealId: DEAL_ID, legIndex: 0 }));
    expect(ops.splitNote).toHaveBeenCalledWith(expect.objectContaining({ recipientAddress: OTHER_WALLET, recipientNoteKey: RECIPIENT_KEY, sendAmountBaseUnits: "1000000" }));
    expect(screen.queryByTestId("handoff-note")).toBeNull();
  });

  it("refuses a send from a wallet that is not the deal's creator, and sends nothing", async () => {
    const ops = makeOps({ walletForKey: vi.fn(async () => OTHER_WALLET) });
    renderPage(vaultWith({ deal: { originator: OTHER_WALLET } }), ops, [payloadFor()]);
    const user = await typeKey(RECIPIENT_KEY);
    await user.click(await screen.findByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_REASONS.notCreator);
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("refuses a send on an expired deal, and sends nothing", async () => {
    const ops = makeOps({ walletForKey: vi.fn(async () => OTHER_WALLET) });
    renderPage(vaultWith({ deal: { expiresAt: NOW - 10 } }), ops, [payloadFor()]);
    const user = await typeKey(RECIPIENT_KEY);
    await user.click(await screen.findByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SEND_REASONS.expired);
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });

  it("refuses a send while a block range could not be read, and sends nothing", async () => {
    const ops = makeOps({ walletForKey: vi.fn(async () => OTHER_WALLET) });
    renderPage(vaultWith({ failFrom: new Set([DEPLOY_BLOCK]) }), ops, [payloadFor()]);
    const user = await typeKey(RECIPIENT_KEY);
    await user.click(await screen.findByRole("button", { name: "Confirm and send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Some blocks could not be read, so the recipient count cannot be checked. Refresh to try again."
    );
    expect(ops.grantRecipientMandate).not.toHaveBeenCalled();
    expect(ops.splitNote).not.toHaveBeenCalled();
  });
});

describe("TransfersPage: the published note key and claims", () => {
  const KEY_DIFFERS = "Your published note key differs from the key this wallet derives now. Claims are blocked for notes sent to the published key.";
  const NO_KEY_PUBLISHED = "No note key is published for this wallet yet. Publish it so senders can pay your wallet address.";
  const REGISTRY_UNREADABLE = "Could not read the note key registry. Try again.";
  const OTHER_KEY = new SigningKey("0x" + "23".repeat(32)).compressedPublicKey;
  const REPUBLISH_WARNING =
    "This wallet already publishes a different note key. Notes sent to the old key stay unreadable after you publish the new one.";

  /** A note sent to this wallet that is still live on its deal. */
  async function liveNote(over: Partial<FakeVault> = {}) {
    const note = payloadFor();
    return vaultWith({ logs: [await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]), ...over });
  }

  it("blocks claims, and says why, when the published key differs", async () => {
    renderPage(await liveNote({ publishedKey: OTHER_KEY }));
    expect(await screen.findByText(KEY_DIFFERS)).toBeInTheDocument();
    expect(await screen.findByText(/from deal/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("offers the claim when the published key is this wallet's key", async () => {
    renderPage(await liveNote({ publishedKey: NOTE_PUB }));
    expect(await screen.findByRole("button", { name: "Claim" })).toBeInTheDocument();
    expect(screen.queryByText(KEY_DIFFERS)).toBeNull();
  });

  it("offers the claim, and asks for a publish, when no key is published", async () => {
    renderPage(await liveNote());
    expect(await screen.findByRole("button", { name: "Claim" })).toBeInTheDocument();
    expect(screen.getByText(NO_KEY_PUBLISHED)).toBeInTheDocument();
  });

  it("holds claims, and says so, when the registry cannot be read", async () => {
    renderPage(await liveNote({ keyCheckFails: true }));
    expect(await screen.findByText(REGISTRY_UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("does not publish over a key it could not read, and says why", async () => {
    const ops = makeOps();
    renderPage(await liveNote({ keyCheckFails: true }), ops);
    await screen.findByText(REGISTRY_UNREADABLE);
    expect(screen.getByRole("button", { name: "Publish note key" })).toBeDisabled();
    expect(screen.getByText("Publishing waits until the published key can be read. Refresh to try again.")).toBeInTheDocument();
    expect(ops.publishNoteKey).not.toHaveBeenCalled();
  });

  it("does not publish while the published key is still being checked", async () => {
    const ops = makeOps();
    renderPage(await liveNote({ keyCheckHangs: true }), ops);
    expect(await screen.findByText("Publishing opens once the published key is checked.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish note key" })).toBeDisabled();
    expect(ops.publishNoteKey).not.toHaveBeenCalled();
  });

  it("checks the key this wallet derives, on connect", async () => {
    const vault = await liveNote();
    renderPage(vault);
    await screen.findByRole("button", { name: "Claim" });
    expect(vault.checkedKeys).toEqual([NOTE_PUB]);
  });

  it("checks again after a publish", async () => {
    const vault = await liveNote();
    renderPage(vault);
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Publish note key" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(await screen.findByText("Published. Senders can now find this wallet with your note key.")).toBeInTheDocument();
    await waitFor(() => expect(vault.checkedKeys).toHaveLength(2));
  });

  it("asks for a confirm before it republishes a different key, and warns that old notes stay unreadable", async () => {
    const ops = makeOps();
    renderPage(await liveNote({ publishedKey: OTHER_KEY }), ops);
    await screen.findByText(KEY_DIFFERS);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Publish note key" }));
    expect(await screen.findByText(REPUBLISH_WARNING)).toBeInTheDocument();
    expect(ops.publishNoteKey).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Publish new key" }));
    expect(await screen.findByText("Published. Senders can now find this wallet with your note key.")).toBeInTheDocument();
    expect(ops.publishNoteKey).toHaveBeenCalledTimes(1);
  });

  it("keeps the published key when the republish is cancelled", async () => {
    const ops = makeOps();
    renderPage(await liveNote({ publishedKey: OTHER_KEY }), ops);
    await screen.findByText(KEY_DIFFERS);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Publish note key" }));
    await user.click(await screen.findByRole("button", { name: "Keep current key" }));
    expect(screen.queryByText(REPUBLISH_WARNING)).toBeNull();
    expect(ops.publishNoteKey).not.toHaveBeenCalled();
  });

  it("checks again on Refresh, so a registry that could not be read can be retried", async () => {
    const vault = await liveNote({ keyCheckFails: true });
    renderPage(vault);
    await screen.findByText(REGISTRY_UNREADABLE);
    vault.keyCheckFails = false;
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: "Claim" })).toBeInTheDocument();
    expect(screen.queryByText(REGISTRY_UNREADABLE)).toBeNull();
  });

  it("does not check the key on a network with no registry, even on Refresh", async () => {
    const vault = await liveNote();
    renderPage(vault, makeOps(), undefined, CARD_CHAIN);
    await screen.findByRole("button", { name: "Claim" });
    // The page first renders on the default network, which has a registry. Clear that first check, then refresh on this network.
    vault.checkedKeys?.splice(0);
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByText(/Checking the chain/)).toBeNull());
    expect(await screen.findByRole("button", { name: "Claim" })).toBeInTheDocument();
    expect(vault.checkedKeys).toEqual([]);
  });
});

describe("TransfersPage: sending to a card", () => {
  /** The card path, on a chain with no registry. */
  const renderCard = (vault: FakeVault, transferOps = makeOps(), notes?: Note[]) => renderPage(vault, transferOps, notes, CARD_CHAIN);

  it("shows your card with your wallet and your note key", async () => {
    renderCard(vaultWith({}));
    expect(await screen.findByText(formatCard(WALLET, NOTE_PUB))).toBeInTheDocument();
  });

  it("refuses something that is not a card, and sends nothing", async () => {
    const ops = renderCard(vaultWith({}), makeOps(), [payloadFor()]);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Recipient card"), addr(0x55));
    expect(await screen.findByText("Paste the card your recipient copied. It starts with charta-card-v1: and holds their wallet address and note key.")).toBeInTheDocument();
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
    renderCard(vaultWith({}), ops, [payloadFor()]);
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
    renderCard(vaultWith({ deal: { cancelled: true } }), ops, [payloadFor()]);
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
    renderCard(vault, ops, [payloadFor()]);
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
    renderCard(vaultWith({ logs: grants, active: new Set([waiting]), mandates }), ops, [payloadFor()]);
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
