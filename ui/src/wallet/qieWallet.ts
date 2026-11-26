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

/// @notice Prefer EIP-6963 discovery (rdns: "me.qiewallet"), then window.qie.
///         Never rely on window.ethereum or isMetaMask alone.
export async function discoverQieProvider(): Promise<Eip1193Provider | null> {
  if (typeof window === "undefined") return null;

  const discovered = await new Promise<Eip1193Provider | null>((resolve) => {
    let settled = false;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<Eip6963AnnounceDetail>).detail;
      if (detail?.info?.rdns === "me.qiewallet" && !settled) {
        settled = true;
        window.removeEventListener("eip6963:announceProvider", handler);
        resolve(detail.provider);
      }
    };
    window.addEventListener("eip6963:announceProvider", handler);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      if (!settled) {
        settled = true;
        window.removeEventListener("eip6963:announceProvider", handler);
        resolve(null);
      }
    }, 150);
  });

  if (discovered) return discovered;
  const win = window as unknown as { qie?: Eip1193Provider };
  return win.qie ?? null;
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
    if (code === 4902 && target === "testnet") {
      throw new Error(
        "QIE Testnet (1983) is hidden in QIE Wallet. Open QIE Wallet Settings -> Enable Testnet toggle, then retry."
      );
    }
    if (code === 4902) {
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
      return;
    }
    throw err;
  }
}

export function createQieBrowserProvider(provider: Eip1193Provider): BrowserProvider {
  return new BrowserProvider(provider);
}
