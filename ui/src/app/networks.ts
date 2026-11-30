import type { ChainConfig } from "../chain/vault";

export type NetworkKey = "testnet" | "mainnet";

export const NETWORKS: Record<NetworkKey, ChainConfig & { label: string; explorer: string }> = {
  testnet: {
    label: "QIE Testnet (1983)",
    explorer: "https://testnet.qie.digital",
    chainId: 1983,
    vault: "0x8514bCb1c32D9C62877079eA18Ef864a9aAB0b0b",
    deployBlock: 10029419,
    noteKeyRegistry: "0xCDb3519c7644Cd5B07e21391C1E73547a5ba41D6",
    token: "0x4f84A35FdeF6DAEcCEF69FE6854B3281FE28EE5e",
  },
  mainnet: {
    label: "QIE Mainnet (1990)",
    explorer: "https://mainnet.qie.digital",
    chainId: 1990,
    vault: "0x183A05b900ff91f2286151c6ED9a0b3F6bD7535f",
    deployBlock: 12241611,
    noteKeyRegistry: "0xCF2ef4cCf3Cf788EfaA30222Cbc2D0Bec14d9a00",
    token: "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5",
  },
};
