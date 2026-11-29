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
        throw new Error(
          `No ${label} contract at ${address} on the network your wallet is connected to. The wallet's QIE network may use a different RPC. Remove it in the wallet, then use Add network at the top.`
        );
      }
    }
  }
}
