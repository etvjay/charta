import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider, useSession } from "../session";
import { TransfersPage } from "./TransfersPage";
import { noteCommitment } from "../../transfers/notes";
import { DEAL_ID, NOTE_PK, NOTE_PUB, NOW, OTHER_WALLET, WALLET, fakeClaimReader, noteLog, payloadFor, type FakeVault } from "../../test/claimFixtures";

vi.mock("../../transfers/prove", () => ({ zkFilesAvailable: async () => true }));

/** The testnet deploy block, where the page starts its scan. */
const DEPLOY_BLOCK = 10_029_419;
const signer = { getAddress: async () => WALLET, signMessage: async () => "0xsig" } as never;
const noteKey = { privateKey: NOTE_PK, publicKey: NOTE_PUB };

function vaultWith(over: Partial<FakeVault>): FakeVault {
  return { head: DEPLOY_BLOCK + 1000, logs: [], failFrom: new Set(), active: new Set(), spent: new Set(), revoked: false, ...over };
}

function renderPage(vault: FakeVault) {
  const fake = fakeClaimReader(vault);
  const withdrawNote = vi.fn(async () => ({ txHash: "0xclaimtx", approveTxHash: "0xapprovetx" }));
  const transferOps = { createConfidentialDeal: vi.fn(), splitNote: vi.fn(), withdrawNote, mintTestQusdc: vi.fn() };
  render(
    <SessionProvider
      initial={{ baseUrl: "http://localhost:8080", apiKey: "k", signer, address: WALLET, noteKey }}
      makeClaimReader={() => fake.reader}
      transferOps={transferOps as never}
      now={() => NOW * 1000}
    >
      <TransfersPage />
    </SessionProvider>
  );
  return { withdrawNote };
}

describe("TransfersPage: notes for you", () => {
  it("offers a claim for a live note and claims it with that note", async () => {
    const note = payloadFor();
    const { withdrawNote } = renderPage(vaultWith({ logs: [await noteLog(note, DEPLOY_BLOCK + 500)], active: new Set([noteCommitment(note)]) }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Claim" }));
    await waitFor(() =>
      expect(withdrawNote).toHaveBeenCalledWith(expect.objectContaining({ note: expect.objectContaining({ dealId: DEAL_ID, salt: "111", secret: "222" }) }))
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
        transferOps={{ createConfidentialDeal: vi.fn(), splitNote: vi.fn(), withdrawNote: vi.fn(), mintTestQusdc: vi.fn() } as never}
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
