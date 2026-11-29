import type { Signer } from "ethers";
import type { ChainConfig } from "./vault";

const QIE_RPC: Record<number, { name: string; rpc: string }> = {
  1983: { name: "QIE Testnet", rpc: "https://rpc4testnet.qie.digital/" },
  1990: { name: "QIE Mainnet", rpc: "https://rpc1mainnet.qie.digital/" },
};

interface WalletProvider {
  send?: (method: string, params: unknown[]) => Promise<unknown>;
  getCode?: (address: string) => Promise<string>;
}

/**
 * Runs before a wallet action. A wallet on another chain, or one whose RPC points at a different network, answers contract
 * calls with empty data, which ethers reports as "missing revert data". These checks name the real problem instead.
 */
export async function preflight(
  signer: Signer,
  config: ChainConfig,
  contracts: { address: string; label: string }[] = [],
  fetchFn: typeof fetch = (...a) => fetch(...a)
): Promise<void> {
  const provider = signer.provider as WalletProvider | null | undefined;
  if (!provider) return;

  if (provider.send) {
    let walletChain: number | null = null;
    try {
      walletChain = Number(BigInt((await provider.send("eth_chainId", [])) as string));
    } catch {
      walletChain = null;
    }
    if (walletChain !== null && walletChain !== config.chainId) {
      throw new Error(`Your wallet is on chain ${walletChain}, but this page is set to chain ${config.chainId}. Use "Switch wallet network" at the top, then try again.`);
    }
  }

  if (provider.getCode) {
    for (const { address, label } of contracts) {
      let code: string;
      try {
        code = await provider.getCode(address);
      } catch {
        const net = QIE_RPC[config.chainId];
        throw new Error(
          `Your wallet could not read ${net?.name ?? "this network"} (its node returned an RPC error). The RPC saved in the wallet for chain ${config.chainId} is probably down or wrong. Add network does not overwrite a network the wallet already has. Open the wallet's network settings, edit chain ${config.chainId} and set the RPC to ${net?.rpc ?? "the official QIE RPC"}, or delete that network first and then use Add network. If the wallet will not let you, use QIE Wallet.`
        );
      }
      if (code === "0x") {
        const heights = await blockHeights(provider, config.chainId, fetchFn);
        throw new Error(
          `No ${label} contract at ${address} on the network your wallet is connected to. The wallet's QIE network may use a different RPC. Remove it in the wallet, then use Add network at the top.${heights}`
        );
      }
    }
  }
}

async function blockHeight(send: () => Promise<unknown>): Promise<number | null> {
  try {
    return Number(BigInt((await send()) as string));
  } catch {
    return null;
  }
}

async function blockHeights(provider: WalletProvider, chainId: number, fetchFn: typeof fetch): Promise<string> {
  const official = (rpc: string) =>
    blockHeight(async () => {
      const res = await fetchFn(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }) });
      return ((await res.json()) as { result: string }).result;
    });
  const mine = await blockHeight(async () => provider.send?.("eth_blockNumber", []));
  const ours = QIE_RPC[chainId];
  const otherId = chainId === 1983 ? 1990 : 1983;
  const other = QIE_RPC[otherId];
  const [ourHeight, otherHeight] = await Promise.all([ours ? official(ours.rpc) : null, other ? official(other.rpc) : null]);
  if (mine !== null && otherHeight !== null && other && Math.abs(mine - otherHeight) < 5000 && (ourHeight === null || Math.abs(mine - ourHeight) > 5000)) {
    return ` Your wallet answers like ${other.name}, although it says chain ${chainId}. Pick ${ours?.name ?? "the right QIE network"} in the wallet's own network list (turn on its testnet toggle if needed), then reload this page.`;
  }
  return ` For support: your wallet's node is at block ${mine ?? "unknown"}, the official QIE RPC is at block ${ourHeight ?? "unknown"}.`;
}

/**
 * Some wallets read contracts fine but fail the gas estimate with no revert data. The estimate is the only thing that failed,
 * so the transaction is retried once with a fixed limit. A real revert carries data and is not retried.
 */
export async function sendWithGasFallback<T>(send: (overrides?: { gasLimit: bigint }) => Promise<T>, gasLimit = 120000n): Promise<T> {
  try {
    return await send();
  } catch (err) {
    const e = err as { code?: string; data?: unknown };
    if (e?.code === "CALL_EXCEPTION" && (e.data === null || e.data === undefined || e.data === "0x")) return send({ gasLimit });
    throw err;
  }
}
