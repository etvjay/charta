import { Interface, type Signer } from "ethers";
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

/** The gas limit is this many times the gas the official RPC estimates for the call. QIE bills at least half the limit, so 2x costs about what the call uses. */
export const GAS_MARGIN = 2n;

/**
 * Fixed limits, used only when the official RPC cannot estimate a call. Each is at least twice the gas measured for that write
 * on QIE Testnet (see docs/handoffs/QIE-WALLET-GAS-ESTIMATE-2026-11-30.md and docs/handoffs/RECIPIENT-CLAIM-QA-2026-11-30.md for publishNoteKey).
 * revokeMandate has no measurement yet: its limit is an
 * estimate from the EVM gas schedule, to be replaced by a measured revoke during testnet QA.
 */
export const FALLBACK_GAS = {
  approve: 100000n,
  createDeal: 480000n,
  grantMandate: 250000n,
  revokeMandate: 120000n,
  approveTransfer: 280000n,
  zkTransfer: 1020000n,
  zkClaim: 870000n,
  mint: 70000n,
  publishNoteKey: 250000n,
} as const;

/**
 * Gas for a call, as the official QIE RPC estimates it, times GAS_MARGIN. The estimate comes from our side, not the wallet, so it
 * works when the wallet cannot estimate. Null when the RPC cannot answer, so the caller uses FALLBACK_GAS.
 */
export async function officialGasLimit(
  chainId: number,
  tx: { from: string; to: string; data: string },
  fetchFn: typeof fetch = (...a) => fetch(...a)
): Promise<bigint | null> {
  const net = QIE_RPC[chainId];
  if (!net) return null;
  try {
    const res = await fetchFn(net.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_estimateGas", params: [{ from: tx.from, to: tx.to, data: tx.data }] }),
    });
    const body = (await res.json()) as { result?: unknown };
    return typeof body.result === "string" ? BigInt(body.result) * GAS_MARGIN : null;
  } catch {
    return null;
  }
}

/** A gas fit for sendWithGasFallback: estimates this contract call on the official RPC. */
export function officialFit(
  chainId: number,
  from: string,
  to: string,
  abi: readonly string[],
  method: string,
  args: readonly unknown[],
  fetchFn?: typeof fetch
): () => Promise<bigint | null> {
  return async () => officialGasLimit(chainId, { from, to, data: new Interface(abi).encodeFunctionData(method, args) }, fetchFn);
}

export type GasOverrides = { gasLimit: bigint };

/** The gas override as an extra contract argument, or nothing when there is none. */
export function gasArgs(overrides?: GasOverrides): [GasOverrides] | [] {
  return overrides ? [overrides] : [];
}

/** Ethers reports a failed gas estimate with no revert data as CALL_EXCEPTION. A real revert carries data. */
function isWalletEstimateFailure(err: unknown): boolean {
  const e = err as { code?: unknown; data?: unknown } | null;
  return e?.code === "CALL_EXCEPTION" && (e.data === null || e.data === undefined || e.data === "0x");
}

/** The wallet's own words for an error, without the transaction ethers attaches to it. */
function walletWords(err: unknown): string {
  const e = err as { info?: { error?: { message?: unknown } }; shortMessage?: unknown; message?: unknown } | null;
  const inner = e?.info?.error?.message;
  if (typeof inner === "string" && inner) return inner;
  if (typeof e?.shortMessage === "string" && e.shortMessage) return e.shortMessage;
  return e instanceof Error ? e.message : String(err);
}

/**
 * Some wallets cannot estimate a contract call and fail with no revert data. The estimate is the only step that failed, so
 * the same transaction is sent once more with a gas limit: the fitted one if fit has one, else the fixed one. A real revert
 * carries data and is not retried.
 */
export async function sendWithGasFallback<T>(
  send: (overrides?: GasOverrides) => Promise<T>,
  fallbackGas: bigint,
  fit?: () => Promise<bigint | null>
): Promise<T> {
  try {
    return await send();
  } catch (estimateErr) {
    if (!isWalletEstimateFailure(estimateErr)) throw estimateErr;
    const fitted = fit ? await Promise.resolve().then(fit).catch(() => null) : null;
    try {
      return await send({ gasLimit: fitted ?? fallbackGas });
    } catch (retryErr) {
      throw new Error(
        `Your wallet could not estimate the gas for this step ("${walletWords(estimateErr)}"). Charta sent it again with a gas limit, but the wallet failed again ("${walletWords(retryErr)}").`
      );
    }
  }
}
