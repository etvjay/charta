import { BrowserProvider } from "ethers";

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

interface Eip6963AnnounceDetail {
  info: { rdns: string; name: string };
  provider: Eip1193Provider;
}

export const QIE_NETWORKS = {
  mainnet: {
    chainId: 1990,
    chainIdHex: "0x7c6",
    chainName: "QIE Mainnet",
    rpcUrls: ["https://rpc1mainnet.qie.digital/"],
    nativeCurrency: { name: "QIE", symbol: "QIE", decimals: 18 },
    blockExplorerUrls: ["https://mainnet.qie.digital/"],
  },
  testnet: {
    chainId: 1983,
    chainIdHex: "0x7bf",
    chainName: "QIE Testnet",
    rpcUrls: ["https://rpc4testnet.qie.digital/"],
    nativeCurrency: { name: "QIE", symbol: "QIE", decimals: 18 },
    blockExplorerUrls: ["https://testnet.qie.digital/"],
  },
} as const;

export interface WalletOption {
  id: string;
  name: string;
  provider: Eip1193Provider;
}

const QIE_RDNS = "me.qiewallet";

/// @notice Lists every EIP-1193 wallet in the page: EIP-6963 announcements first,
///         then the legacy globals some wallets still use. QIE Wallet sorts first.
export async function discoverWallets(waitMs = 300): Promise<WalletOption[]> {
  if (typeof window === "undefined") return [];
  const found = new Map<Eip1193Provider, WalletOption>();
  const add = (id: string, name: string, provider: unknown) => {
    const p = provider as Eip1193Provider | undefined;
    if (p && typeof p.request === "function" && !found.has(p)) found.set(p, { id, name, provider: p });
  };

  const onAnnounce = (event: Event) => {
    const detail = (event as CustomEvent<Eip6963AnnounceDetail>).detail;
    if (detail?.info) add(detail.info.rdns || detail.info.name, detail.info.name, detail.provider);
  };
  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, waitMs));
  window.removeEventListener("eip6963:announceProvider", onAnnounce);

  const g = window as unknown as {
    qie?: Eip1193Provider;
    keplr?: { ethereum?: Eip1193Provider };
    bitkeep?: { ethereum?: Eip1193Provider };
    ethereum?: Eip1193Provider & { providers?: Eip1193Provider[] };
  };
  add(QIE_RDNS, "QIE Wallet", g.qie);
  add("keplr", "Keplr", g.keplr?.ethereum);
  add("bitget", "Bitget Wallet", g.bitkeep?.ethereum);
  for (const p of g.ethereum?.providers ?? []) add("injected", "Browser wallet", p);
  add("injected", "Browser wallet", g.ethereum);

  return [...found.values()].sort((a, b) => Number(b.id === QIE_RDNS) - Number(a.id === QIE_RDNS));
}

/// @notice Asks the wallet to add the QIE network (chain id, RPC address, symbol, explorer) and switch to it.
export async function addQieNetwork(provider: Eip1193Provider, target: "mainnet" | "testnet"): Promise<void> {
  const net = QIE_NETWORKS[target];
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: net.chainIdHex,
        chainName: net.chainName,
        rpcUrls: net.rpcUrls,
        nativeCurrency: net.nativeCurrency,
        blockExplorerUrls: net.blockExplorerUrls,
      },
    ],
  });
}

export async function switchToQieNetwork(
  provider: Eip1193Provider,
  target: "mainnet" | "testnet"
): Promise<void> {
  const net = QIE_NETWORKS[target];
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: net.chainIdHex }],
    });
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 4902) {
      await addQieNetwork(provider, target);
      return;
    }
    throw err;
  }
}

export function createQieBrowserProvider(provider: Eip1193Provider): BrowserProvider {
  return new BrowserProvider(provider);
}
