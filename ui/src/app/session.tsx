import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { Signer } from "ethers";
import {
  ChartaClient,
  type BusinessProfile,
  type CreateDealInput,
  type CreateDealResponse,
  type DealSummary,
  type RelayClaimPayload,
  type ScopedDealView,
} from "../api/client";
import { approveTransfer, fundDeal, grantMandate, signClaim, type ChainConfig } from "../chain/vault";
import { createQieBrowserProvider, discoverWallets, switchToQieNetwork, addQieNetwork, type WalletOption } from "../wallet/qieWallet";
import { NETWORKS, type NetworkKey } from "./networks";
import { getRuntimeConfig } from "../runtimeConfig";
import { createConfidentialDeal, mintTestQusdc, splitNote, withdrawNote } from "../transfers/chain";
import { grantRecipientMandate, revokeRecipientMandate } from "../transfers/recipients";
import { publishNoteKey, walletForKey } from "../transfers/registry";
import { deriveNoteKey, type NoteKey } from "../transfers/noteKey";
import { vaultClaimReader, type ClaimReader, type ClaimScan } from "../transfers/claims";
import type { Note } from "../transfers/notes";

export interface ClientLike {
  listDeals(): Promise<{ deals: DealSummary[]; total: number }>;
  getView(dealId: string): Promise<ScopedDealView>;
  createDeal(input: CreateDealInput, idempotencyKey?: string): Promise<CreateDealResponse>;
  relayClaim(dealId: string, payload: RelayClaimPayload): Promise<{ txHash: string }>;
  getReceipt(dealId: string, legIndex: number): Promise<Record<string, unknown>>;
  establishBusiness(input: { qieId: string; legalName: string; jurisdiction: string; spendingPubKey: string }): Promise<BusinessProfile>;
  resolveQieId(qieId: string): Promise<BusinessProfile>;
  issueApiKey(actorAddress: string, qieId: string, role: "ORG_ADMIN" | "OPERATOR" | "AUDITOR" | "ERP_SERVICE"): Promise<{ keyId: string; rawApiKey: string; role: string }>;
  listApiKeys(): Promise<{ keys: Array<{ keyId: string; role?: string; revoked?: boolean; createdAt?: string }> }>;
}

export interface ChainOps {
  fundDeal: typeof fundDeal;
  approveTransfer: typeof approveTransfer;
  grantMandate: typeof grantMandate;
  signClaim: typeof signClaim;
}

export interface TransferOps {
  createConfidentialDeal: typeof createConfidentialDeal;
  splitNote: typeof splitNote;
  withdrawNote: typeof withdrawNote;
  mintTestQusdc: typeof mintTestQusdc;
  grantRecipientMandate: typeof grantRecipientMandate;
  revokeRecipientMandate: typeof revokeRecipientMandate;
  publishNoteKey: typeof publishNoteKey;
  walletForKey: typeof walletForKey;
}

export interface SessionInitial {
  baseUrl?: string;
  apiKey?: string;
  signer?: Signer;
  address?: string;
  noteKey?: NoteKey;
  notes?: Note[];
}

interface SessionProviderProps {
  children: ReactNode;
  makeClient?: (config: { baseUrl: string; apiKey: string; signer: Signer }) => ClientLike;
  connectWallet?: (walletId?: string) => Promise<Signer>;
  listWallets?: () => Promise<WalletOption[]>;
  chainOps?: ChainOps;
  transferOps?: TransferOps;
  makeClaimReader?: (chain: ChainConfig) => ClaimReader;
  now?: () => number;
  initial?: SessionInitial;
}

export interface Session {
  baseUrl: string;
  setBaseUrl(v: string): void;
  apiKey: string;
  setApiKey(v: string): void;
  network: NetworkKey;
  selectNetwork(key: NetworkKey): void;
  chain: ChainConfig;
  setChain(c: ChainConfig): void;
  signer: Signer | null;
  address: string;
  connect(walletId?: string): Promise<void>;
  listWallets(): Promise<WalletOption[]>;
  connected: boolean;
  client(): ClientLike;
  chainOps: ChainOps;
  now(): number;
  loadDeal(dealId: string, force?: boolean): Promise<ScopedDealView>;
  known: string[];
  remember(dealId: string): void;
  views: Record<string, ScopedDealView>;
  walletChainId: number | null;
  switchWalletNetwork(key?: NetworkKey): Promise<void>;
  addNetwork(): Promise<void>;
  transferOps: TransferOps;
  noteKey: NoteKey | null;
  createNoteKey(): Promise<void>;
  notes: Note[];
  addNotes(n: Note[]): void;
  replaceNote(old: Note, next: Note): void;
  removeNote(note: Note): void;
  claimReader(): ClaimReader;
  claimScan: ClaimScan | null;
  setClaimScan: Dispatch<SetStateAction<ClaimScan | null>>;
}

async function defaultConnectWallet(walletId?: string): Promise<Signer> {
  const wallets = await discoverWallets();
  const chosen = (walletId && wallets.find((w) => w.id === walletId)) || wallets[0];
  if (!chosen) throw new Error("No wallet found. Install a wallet that supports EVM networks, such as QIE Wallet, Keplr or Bitget, then reload.");
  await chosen.provider.request({ method: "eth_requestAccounts" });
  return createQieBrowserProvider(chosen.provider).getSigner();
}


const defaultMakeClient: NonNullable<SessionProviderProps["makeClient"]> = (config) => new ChartaClient(config);
const defaultTransferOps: TransferOps = { createConfidentialDeal, splitNote, withdrawNote, mintTestQusdc, grantRecipientMandate, revokeRecipientMandate, publishNoteKey, walletForKey };
const defaultChainOps: ChainOps = { fundDeal, approveTransfer, grantMandate, signClaim };

/** Set VITE_API_URL at build time to point the app at a hosted API. */
const defaultApiUrl = () => getRuntimeConfig().apiUrl || (import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8080";

const SessionContext = createContext<Session | null>(null);

/** Everything lives in memory. Nothing here is written to storage, so a reload clears the API key and wallet link. */
export function SessionProvider({
  children,
  makeClient = defaultMakeClient,
  connectWallet = defaultConnectWallet,
  listWallets = connectWallet === defaultConnectWallet ? discoverWallets : async () => [],
  chainOps = defaultChainOps,
  transferOps = defaultTransferOps,
  makeClaimReader = vaultClaimReader,
  now = Date.now,
  initial,
}: SessionProviderProps) {
  const [baseUrl, setBaseUrlState] = useState(initial?.baseUrl ?? defaultApiUrl());
  // Once the user (or the caller) fixes an API address, switching network must not replace it.
  const baseUrlPinned = useRef(initial?.baseUrl !== undefined);
  const setBaseUrl = useCallback((v: string) => {
    baseUrlPinned.current = true;
    setBaseUrlState(v);
  }, []);
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? "");
  const [network, setNetwork] = useState<NetworkKey>("testnet");
  const [chain, setChain] = useState<ChainConfig>(NETWORKS.testnet);
  const [signer, setSigner] = useState<Signer | null>(initial?.signer ?? null);
  const [address, setAddress] = useState(initial?.address ?? "");
  const [views, setViews] = useState<Record<string, ScopedDealView>>({});
  const [known, setKnown] = useState<string[]>([]);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [noteKey, setNoteKey] = useState<NoteKey | null>(initial?.noteKey ?? null);
  const [notes, setNotes] = useState<Note[]>(initial?.notes ?? []);
  const [claimScan, setClaimScan] = useState<ClaimScan | null>(null);
  const viewsRef = useRef(views);
  viewsRef.current = views;

  const client = useCallback(() => makeClient({ baseUrl, apiKey, signer: signer as Signer }), [makeClient, baseUrl, apiKey, signer]);

  const remember = useCallback((id: string) => setKnown((k) => (k.includes(id) ? k : [...k, id])), []);

  const readWalletChain = useCallback(async () => {
    try {
      const p = signer?.provider as { send?: (m: string, p: unknown[]) => Promise<unknown> } | null | undefined;
      if (!p?.send) return setWalletChainId(null);
      setWalletChainId(Number(BigInt((await p.send("eth_chainId", [])) as string)));
    } catch {
      setWalletChainId(null);
    }
  }, [signer]);

  useEffect(() => {
    if (!signer) return;
    const timer = setInterval(() => void readWalletChain(), 2000);
    return () => clearInterval(timer);
  }, [signer, readWalletChain]);

  useEffect(() => {
    void readWalletChain();
  }, [readWalletChain, chain.chainId]);

  const addNetwork = useCallback(async () => {
    if (chain.chainId !== 1990 && chain.chainId !== 1983) throw new Error("Only QIE Mainnet and QIE Testnet can be added from here.");
    const target = chain.chainId === 1990 ? "mainnet" : "testnet";
    const raw = signer?.provider as { send?: (m: string, p: unknown[]) => Promise<unknown> } | null | undefined;
    if (raw?.send) {
      await addQieNetwork({ request: ({ method, params }) => raw.send!(method, params ?? []), on() {}, removeListener() {} }, target);
    } else {
      const wallets = await listWallets();
      if (!wallets[0]) throw new Error("No wallet found. Install a wallet that supports EVM networks, then reload.");
      await addQieNetwork(wallets[0].provider, target);
    }
    await readWalletChain();
  }, [signer, chain.chainId, listWallets, readWalletChain]);

  const switchWalletNetwork = useCallback(async (key?: NetworkKey) => {
    const targetChainId = key ? NETWORKS[key].chainId : chain.chainId;
    const provider = signer?.provider as { send?: (m: string, p: unknown[]) => Promise<unknown> } | null | undefined;
    if (!provider?.send) throw new Error("This wallet cannot switch networks from here. Switch in the wallet.");
    const adapter = {
      request: ({ method, params }: { method: string; params?: unknown[] }) => provider.send!(method, params ?? []),
      on() {},
      removeListener() {},
    };
    if (targetChainId === 1990 || targetChainId === 1983) {
      await switchToQieNetwork(adapter, targetChainId === 1990 ? "mainnet" : "testnet");
    } else {
      await provider.send("wallet_switchEthereumChain", [{ chainId: "0x" + targetChainId.toString(16) }]);
    }
    await readWalletChain();
  }, [signer, chain.chainId, readWalletChain]);

  const createNoteKey = useCallback(async () => {
    if (!signer) throw new Error("Connect your wallet first.");
    setNoteKey(await deriveNoteKey(signer));
  }, [signer]);

  const connect = useCallback(async (walletId?: string) => {
    const s = await connectWallet(walletId);
    setAddress(await s.getAddress());
    setSigner(s);
  }, [connectWallet]);

  const loadDeal = useCallback(
    async (dealId: string, force = false) => {
      const cached = viewsRef.current[dealId];
      if (cached && !force) return cached;
      const view = await client().getView(dealId);
      setViews((v) => ({ ...v, [dealId]: view }));
      setKnown((k) => (k.includes(dealId) ? k : [...k, dealId]));
      return view;
    },
    [client]
  );

  const value = useMemo<Session>(
    () => ({
      baseUrl,
      setBaseUrl,
      apiKey,
      setApiKey,
      network,
      selectNetwork: (key) => {
        if (signer) switchWalletNetwork(key).catch(() => {});
        setNetwork(key);
        setChain(NETWORKS[key]);
        if (!baseUrlPinned.current) {
          const next = key === "mainnet" ? getRuntimeConfig().mainnetApiUrl : defaultApiUrl();
          if (next) setBaseUrlState(next);
        }
      },
      chain,
      setChain,
      signer,
      address,
      connect,
      connected: Boolean(signer && baseUrl.trim()),
      client,
      chainOps,
      now,
      loadDeal,
      known,
      remember,
      views,
      walletChainId,
      switchWalletNetwork,
      addNetwork,
      listWallets,
      transferOps,
      noteKey,
      createNoteKey,
      notes,
      addNotes: (n) => setNotes((cur) => [...cur, ...n.filter((x) => !cur.some((c) => c.salt === x.salt))]),
      removeNote: (old) => setNotes((cur) => cur.filter((x) => x.salt !== old.salt)),
      replaceNote: (old, next) => setNotes((cur) => cur.map((x) => (x.salt === old.salt ? next : x))),
      claimReader: () => makeClaimReader(chain),
      claimScan,
      setClaimScan,
    }),
    [baseUrl, apiKey, network, chain, signer, address, connect, client, chainOps, now, loadDeal, known, remember, views, walletChainId, switchWalletNetwork, addNetwork, listWallets, transferOps, noteKey, createNoteKey, notes, claimScan, makeClaimReader]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession must be used inside SessionProvider");
  return s;
}
