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
import { noteKeyFor, publishNoteKey, walletForKey } from "../transfers/registry";
import { deriveKeyring, ringPrivateKeys, type NoteKey, type NoteKeyring } from "../transfers/noteKey";
import { createKeystore, type Keystore } from "../vault/keystore";
import { idbKV } from "../vault/kv";
import { exportBackup as sealBackup, importBackup as openBackup } from "../vault/backup";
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
  noteKeyFor: typeof noteKeyFor;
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
  /** Where the keyring and notes are kept, sealed. Undefined uses this browser's IndexedDB. Null keeps everything in memory. */
  keystore?: Keystore | null;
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
  /** Keys made by older versions. They read and recover what they made, and never publish. */
  legacyNoteKeys: NoteKey[];
  /** Every private key to scan and recover with, current first. */
  noteKeyRing: string[];
  createNoteKey(): Promise<void>;
  /** True when the keyring and notes are kept, sealed, in this browser. */
  persisted: boolean;
  forgetDevice(): Promise<void>;
  exportBackup(password: string): Promise<string>;
  importBackup(text: string, password: string): Promise<void>;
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
const defaultTransferOps: TransferOps = { createConfidentialDeal, splitNote, withdrawNote, mintTestQusdc, grantRecipientMandate, revokeRecipientMandate, publishNoteKey, walletForKey, noteKeyFor };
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
  keystore,
}: SessionProviderProps) {
  const store = useMemo<Keystore | null>(() => {
    if (keystore !== undefined) return keystore;
    const kv = idbKV();
    return kv ? createKeystore(kv) : null;
  }, [keystore]);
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
  const scope = `${address.toLowerCase()}|${chain.chainId}`;
  // The ring and the notes are tagged with the wallet (and chain) they belong to. Another wallet or chain reads as empty.
  const [ringState, setRingState] = useState<{ address: string; ring: NoteKeyring | null }>({
    address: (initial?.address ?? "").toLowerCase(),
    ring: initial?.noteKey ? { current: initial.noteKey, legacy: [] } : null,
  });
  const [notesState, setNotesState] = useState<{ scope: string; notes: Note[] }>({ scope, notes: initial?.notes ?? [] });
  const ring = ringState.address === address.toLowerCase() ? ringState.ring : null;
  const noteKey = ring?.current ?? null;
  const notes = notesState.scope === scope ? notesState.notes : [];
  /** Scopes whose stored notes have been read. Nothing is saved over a scope before its read finishes. */
  const loadedScopes = useRef(new Set<string>());
  const mutateNotes = useCallback(
    (f: (cur: Note[]) => Note[]) => {
      loadedScopes.current.add(scope);
      setNotesState((cur) => ({ scope, notes: f(cur.scope === scope ? cur.notes : []) }));
    },
    [scope]
  );

  useEffect(() => {
    if (!store || !address) return;
    let live = true;
    const wallet = address.toLowerCase();
    void store.loadRing(address).then((stored) => {
      if (live && stored) setRingState((cur) => (cur.address === wallet && cur.ring ? cur : { address: wallet, ring: stored }));
    });
    return () => {
      live = false;
    };
  }, [store, address]);

  useEffect(() => {
    if (!store || !address) return;
    let live = true;
    void store.loadNotes(address, chain.chainId).then((stored) => {
      if (!live) return;
      loadedScopes.current.add(scope);
      if (!stored) return;
      setNotesState((cur) => {
        const have = cur.scope === scope ? cur.notes : [];
        return { scope, notes: [...have, ...stored.filter((n) => !have.some((h) => h.salt === n.salt))] };
      });
    });
    return () => {
      live = false;
    };
  }, [store, address, chain.chainId, scope]);

  useEffect(() => {
    if (!store || !address || notesState.scope !== scope || !loadedScopes.current.has(scope)) return;
    void store.saveNotes(address, chain.chainId, notesState.notes);
  }, [store, address, chain.chainId, scope, notesState]);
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
    const wallet = (await signer.getAddress()).toLowerCase();
    const next = await deriveKeyring(signer);
    setRingState({ address: wallet, ring: next });
    await store?.saveRing(wallet, next);
  }, [signer, store]);

  const forgetDevice = useCallback(async () => {
    loadedScopes.current.clear();
    setRingState({ address: address.toLowerCase(), ring: null });
    setNotesState({ scope, notes: [] });
    await store?.wipe(address);
  }, [store, address, scope]);

  const exportBackup = useCallback(
    async (password: string) => {
      if (!ring || !address) throw new Error("Create your note key first.");
      const byChain: Record<string, Note[]> = {};
      for (const net of Object.values(NETWORKS)) {
        const stored = (await store?.loadNotes(address, net.chainId)) ?? [];
        byChain[String(net.chainId)] = net.chainId === chain.chainId ? [...notes, ...stored.filter((n) => !notes.some((h) => h.salt === n.salt))] : stored;
      }
      return sealBackup({ address, ring, notes: byChain }, password);
    },
    [ring, address, store, chain.chainId, notes]
  );

  const importBackup = useCallback(
    async (text: string, password: string) => {
      const data = await openBackup(text, password);
      if (!address || data.address.toLowerCase() !== address.toLowerCase()) throw new Error("This backup was made for another wallet. Connect that wallet, then import it.");
      setRingState({ address: address.toLowerCase(), ring: data.ring });
      await store?.saveRing(address, data.ring);
      for (const [id, list] of Object.entries(data.notes)) {
        if (Number(id) !== chain.chainId) await store?.saveNotes(address, Number(id), list);
      }
      mutateNotes((cur) => [...cur, ...(data.notes[String(chain.chainId)] ?? []).filter((n) => !cur.some((c) => c.salt === n.salt))]);
    },
    [address, store, chain.chainId, mutateNotes]
  );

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
      legacyNoteKeys: ring?.legacy ?? [],
      noteKeyRing: ring ? ringPrivateKeys(ring) : [],
      createNoteKey,
      persisted: store !== null,
      forgetDevice,
      exportBackup,
      importBackup,
      notes,
      addNotes: (n) => mutateNotes((cur) => [...cur, ...n.filter((x) => !cur.some((c) => c.salt === x.salt))]),
      removeNote: (old) => mutateNotes((cur) => cur.filter((x) => x.salt !== old.salt)),
      replaceNote: (old, next) => mutateNotes((cur) => cur.map((x) => (x.salt === old.salt ? next : x))),
      claimReader: () => makeClaimReader(chain),
      claimScan,
      setClaimScan,
    }),
    [baseUrl, apiKey, network, chain, signer, address, connect, client, chainOps, now, loadDeal, known, remember, views, walletChainId, switchWalletNetwork, addNetwork, listWallets, transferOps, noteKey, ring, createNoteKey, store, forgetDevice, exportBackup, importBackup, mutateNotes, notes, claimScan, makeClaimReader]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession must be used inside SessionProvider");
  return s;
}
