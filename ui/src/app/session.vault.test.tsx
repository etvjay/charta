import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Wallet } from "ethers";
import { SessionProvider, useSession, type Session } from "./session";
import { createKeystore } from "../vault/keystore";
import { memoryKV } from "../vault/kv";
import { NETWORKS } from "./networks";
import type { Note } from "../transfers/notes";

const wallet = new Wallet("0x" + "21".repeat(32));
const other = new Wallet("0x" + "22".repeat(32));
const note = (salt: string): Note => ({ dealId: "0x" + "12".repeat(32), legIndex: 0, stealthAddress: wallet.address, amountBaseUnits: "5", salt, secret: "9" });

function mount(store: ReturnType<typeof createKeystore>, signer: Wallet = wallet) {
  const ref: { s: Session | null } = { s: null };
  function Probe() {
    ref.s = useSession();
    return null;
  }
  const view = render(
    <SessionProvider keystore={store} initial={{ baseUrl: "http://x", apiKey: "k", signer, address: signer.address }}>
      <Probe />
    </SessionProvider>
  );
  return { ref, ...view };
}

describe("session vault", () => {
  it("restores the keyring and notes after a reload with no new signature", async () => {
    const store = createKeystore(memoryKV());
    const first = mount(store);
    await act(async () => first.ref.s!.createNoteKey());
    await act(async () => first.ref.s!.addNotes([note("1")]));
    await waitFor(async () => expect(await store.loadNotes(wallet.address, 1983)).toEqual([note("1")]));
    const created = first.ref.s!.noteKey;
    first.unmount();

    const spy = vi.spyOn(wallet, "signMessage");
    const second = mount(store);
    await waitFor(() => expect(second.ref.s!.noteKey).toEqual(created));
    await waitFor(() => expect(second.ref.s!.notes).toEqual([note("1")]));
    expect(second.ref.s!.noteKeyRing).toHaveLength(2);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("starts empty for a wallet that has stored nothing", async () => {
    const store = createKeystore(memoryKV());
    const a = mount(store);
    await act(async () => a.ref.s!.createNoteKey());
    await act(async () => a.ref.s!.addNotes([note("1")]));
    await waitFor(async () => expect(await store.loadRing(wallet.address)).not.toBeNull());
    a.unmount();
    const b = mount(store, other);
    await act(async () => {});
    expect(b.ref.s!.noteKey).toBeNull();
    expect(b.ref.s!.notes).toEqual([]);
  });

  it("keeps notes for one chain from showing on another", async () => {
    const store = createKeystore(memoryKV());
    const a = mount(store);
    await act(async () => a.ref.s!.createNoteKey());
    await act(async () => a.ref.s!.addNotes([note("1")]));
    await waitFor(async () => expect(await store.loadNotes(wallet.address, 1983)).toEqual([note("1")]));
    act(() => a.ref.s!.selectNetwork("mainnet"));
    await waitFor(() => expect(a.ref.s!.chain.chainId).toBe(NETWORKS.mainnet.chainId));
    expect(a.ref.s!.notes).toEqual([]);
    act(() => a.ref.s!.selectNetwork("testnet"));
    await waitFor(() => expect(a.ref.s!.notes).toEqual([note("1")]));
  });

  it("forgets this device: clears the screen and the store", async () => {
    const store = createKeystore(memoryKV());
    const a = mount(store);
    await act(async () => a.ref.s!.createNoteKey());
    await act(async () => a.ref.s!.addNotes([note("1")]));
    await waitFor(async () => expect(await store.loadRing(wallet.address)).not.toBeNull());
    await act(async () => a.ref.s!.forgetDevice());
    expect(a.ref.s!.noteKey).toBeNull();
    expect(a.ref.s!.notes).toEqual([]);
    expect(await store.loadRing(wallet.address)).toBeNull();
    expect(await store.loadNotes(wallet.address, 1983)).toBeNull();
  });

  it("restores a backup into the store and the screen", async () => {
    const source = createKeystore(memoryKV());
    const a = mount(source);
    await act(async () => a.ref.s!.createNoteKey());
    await act(async () => a.ref.s!.addNotes([note("1")]));
    await waitFor(async () => expect(await source.loadNotes(wallet.address, 1983)).toEqual([note("1")]));
    const file = await a.ref.s!.exportBackup("correct horse battery");
    const key = a.ref.s!.noteKey;
    a.unmount();

    const fresh = createKeystore(memoryKV());
    const b = mount(fresh);
    await act(async () => b.ref.s!.importBackup(file, "correct horse battery"));
    expect(b.ref.s!.noteKey).toEqual(key);
    expect(b.ref.s!.notes).toEqual([note("1")]);
    expect(await fresh.loadRing(wallet.address)).not.toBeNull();
  });

  it("refuses a backup made for another wallet", async () => {
    const source = createKeystore(memoryKV());
    const a = mount(source, other);
    await act(async () => a.ref.s!.createNoteKey());
    const file = await a.ref.s!.exportBackup("correct horse battery");
    a.unmount();
    const b = mount(createKeystore(memoryKV()));
    await expect(b.ref.s!.importBackup(file, "correct horse battery")).rejects.toThrow("another wallet");
  });
});
