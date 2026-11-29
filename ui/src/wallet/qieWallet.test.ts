// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { discoverWallets } from "./qieWallet";

const fake = () => ({ request: async () => null, on() {}, removeListener() {} });

function announce(rdns: string, name: string, provider: unknown) {
  window.addEventListener("eip6963:requestProvider", () => {
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { rdns, name }, provider } }));
  });
}

afterEach(() => {
  const w = window as unknown as Record<string, unknown>;
  delete w.ethereum;
  delete w.qie;
  delete w.keplr;
  delete w.bitkeep;
});

describe("discoverWallets", () => {
  it("finds non-QIE wallets announced over EIP-6963 and lists QIE Wallet first", async () => {
    announce("com.bitget.web3", "Bitget Wallet", fake());
    announce("me.qiewallet", "QIE Wallet", fake());
    const wallets = await discoverWallets(20);
    expect(wallets.map((w) => w.name)).toEqual(["QIE Wallet", "Bitget Wallet"]);
  });

  it("falls back to window.ethereum and Keplr's EVM provider, without duplicates", async () => {
    const eth = fake();
    const w = window as unknown as Record<string, unknown>;
    w.ethereum = eth;
    w.keplr = { ethereum: fake() };
    const wallets = await discoverWallets(20);
    expect(wallets.filter((x) => x.provider === eth)).toHaveLength(1);
    expect(wallets.some((x) => x.name === "Keplr")).toBe(true);
  });
});
