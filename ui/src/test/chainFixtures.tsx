import { useEffect } from "react";
import { NETWORKS } from "../app/networks";
import { useSession } from "../app/session";
import type { ChainConfig } from "../chain/vault";

/** QIE Testnet with no note key registry, so the Transfers page takes a recipient card. */
export const CARD_CHAIN: ChainConfig = { ...NETWORKS.testnet, noteKeyRegistry: undefined };

/** Sets the session's chain once the page is mounted, for tests that need another network. */
export function OnChain({ chain }: { chain: ChainConfig }) {
  const s = useSession();
  useEffect(() => s.setChain(chain), [chain]);
  return null;
}
