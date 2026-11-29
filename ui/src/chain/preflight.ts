import type { Signer } from "ethers";
import type { ChainConfig } from "./vault";

interface WalletProvider {
  send?: (method: string, params: unknown[]) => Promise<unknown>;
  getCode?: (address: string) => Promise<string>;
}

/**
 * Runs before a wallet action. A wallet on another chain, or one whose RPC points at a different network, answers contract
 * calls with empty data, which ethers reports as "missing revert data". These checks name the real problem instead.
 */
export async function preflight(signer: Signer, config: ChainConfig, contracts: { address: string; label: string }[] = []): Promise<void> {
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
      const code = await provider.getCode(address);
      if (code === "0x") {
        throw new Error(
          `No ${label} contract at ${address} on the network your wallet is connected to. The wallet's QIE network may use a different RPC. Remove it in the wallet, then use Add network at the top.`
        );
      }
    }
  }
}
