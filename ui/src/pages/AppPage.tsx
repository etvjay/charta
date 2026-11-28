import { useState } from "react";
import type { Signer } from "ethers";
import {
  ChartaClient,
  type CreateDealInput,
  type CreateDealResponse,
  type RelayClaimPayload,
  type ScopedDealView,
  type ScopedLeg,
} from "../api/client";
import { approveTransfer, fundDeal, grantMandate, signClaim, type ChainConfig } from "../chain/vault";
import { NETWORKS, type NetworkKey } from "../app/networks";
import { createQieBrowserProvider, discoverQieProvider } from "../wallet/qieWallet";

interface ClientLike {
  getView(dealId: string): Promise<ScopedDealView>;
  createDeal(input: CreateDealInput, idempotencyKey?: string): Promise<CreateDealResponse>;
  relayClaim(dealId: string, payload: RelayClaimPayload): Promise<{ txHash: string }>;
  getReceipt(dealId: string, legIndex: number): Promise<Record<string, unknown>>;
}

interface ChainOps {
  fundDeal: typeof fundDeal;
  approveTransfer: typeof approveTransfer;
  grantMandate: typeof grantMandate;
  signClaim: typeof signClaim;
}

interface AppPageProps {
  makeClient?: (config: { baseUrl: string; apiKey: string; signer: Signer }) => ClientLike;
  connectWallet?: () => Promise<Signer>;
  chainOps?: ChainOps;
  now?: () => number;
}

const ROLE_LABEL: Record<ScopedLeg["role"], string> = {
  ORIGINATOR: "Originator",
  ACTOR: "Actor",
  APPROVER: "Approver",
  OBSERVER: "Observer",
};

const CLAIM_WINDOW_SECONDS = 3600;

export function formatQusdc(baseUnits: string): string {
  const raw = baseUnits.replace(/^0+(?=\d)/, "");
  const padded = raw.padStart(7, "0");
  const whole = padded.slice(0, -6);
  const frac = padded.slice(-6).replace(/0+$/, "");
  return `${whole}${frac ? "." + frac : ""} QUSDC`;
}

function shortHex(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function dealTemplate(nowMs: number): string {
  return JSON.stringify(
    {
      dealId: `PO-${new Date(nowMs).toISOString().slice(0, 10)}-001`,
      expiresAt: Math.floor(nowMs / 1000) + 7 * 24 * 3600,
      legs: [
        {
          legIndex: 0,
          title: "Goods",
          actorAddress: "0xSupplierWallet",
          actorSpendingPubKey: "0xSupplierUncompressedPublicKey",
          observerAddresses: [],
          amountBaseUnits: "1000000",
          approvalThreshold: 1,
          approverAddresses: ["0xApproverWallet"],
          terms: { incoterms: "FOB" },
          redactedFieldsForActor: [],
          redactedFieldsForObserver: [],
        },
      ],
    },
    null,
    2
  );
}

async function defaultConnectWallet(): Promise<Signer> {
  const provider = await discoverQieProvider();
  if (!provider) throw new Error("QIE Wallet not found. Install it or open this page in a browser that has it.");
  await provider.request({ method: "eth_requestAccounts" });
  return createQieBrowserProvider(provider).getSigner();
}

const defaultMakeClient: NonNullable<AppPageProps["makeClient"]> = (config) => new ChartaClient(config);
const defaultChainOps: ChainOps = { fundDeal, approveTransfer, grantMandate, signClaim };

interface ActionState {
  pending?: boolean;
  error?: string;
  txHash?: string;
}

export function AppPage({
  makeClient = defaultMakeClient,
  connectWallet = defaultConnectWallet,
  chainOps = defaultChainOps,
  now = Date.now,
}: AppPageProps) {
  const [baseUrl, setBaseUrl] = useState("http://localhost:8080");
  const [apiKey, setApiKey] = useState("");
  const [dealId, setDealId] = useState("");
  const [signer, setSigner] = useState<Signer | null>(null);
  const [address, setAddress] = useState("");
  const [view, setView] = useState<ScopedDealView | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const [network, setNetwork] = useState<NetworkKey>("testnet");
  const [chain, setChain] = useState<ChainConfig>(NETWORKS.testnet);

  const [dealJson, setDealJson] = useState(() => dealTemplate(now()));
  const [created, setCreated] = useState<CreateDealResponse | null>(null);
  const [createState, setCreateState] = useState<ActionState & { fundTxHash?: string }>({});

  const [actions, setActions] = useState<Record<string, ActionState>>({});
  const [holderInputs, setHolderInputs] = useState<Record<number, string>>({});
  const [digestInputs, setDigestInputs] = useState<Record<number, string>>({});
  const [receipt, setReceipt] = useState<{ legIndex: number; json: string } | null>(null);

  const client = () => makeClient({ baseUrl, apiKey, signer: signer as Signer });

  async function onConnect() {
    setError("");
    try {
      const s = await connectWallet();
      setAddress(await s.getAddress());
      setSigner(s);
    } catch (err) {
      setSigner(null);
      setError(err instanceof Error ? err.message : "Could not connect the wallet");
    }
  }

  async function loadDeal(id: string) {
    if (!signer) return;
    setError("");
    setView(null);
    setReceipt(null);
    setLoading(true);
    try {
      setView(await client().getView(id.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the deal");
    } finally {
      setLoading(false);
    }
  }

  function selectNetwork(key: NetworkKey) {
    setNetwork(key);
    setChain(NETWORKS[key]);
  }

  async function fund(deal: CreateDealResponse) {
    setCreateState((s) => ({ ...s, pending: true, error: undefined }));
    try {
      const out = await chainOps.fundDeal({ signer: signer as Signer, config: chain, deal });
      setCreateState({ fundTxHash: out.fundTxHash });
      setDealId(deal.dealId);
      await loadDeal(deal.dealId);
    } catch (err) {
      setCreateState({ error: err instanceof Error ? err.message : "Funding failed" });
    }
  }

  async function onCreateAndFund() {
    if (!signer) return;
    let input: CreateDealInput;
    try {
      const parsed: unknown = JSON.parse(dealJson);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
      input = parsed as CreateDealInput;
    } catch {
      setCreateState({ error: "The deal must be valid JSON (an object)." });
      return;
    }
    setCreateState({ pending: true });
    let deal: CreateDealResponse;
    try {
      deal = await client().createDeal(input, `charta-${now()}`);
    } catch (err) {
      setCreateState({ error: err instanceof Error ? err.message : "Could not create the deal" });
      return;
    }
    setCreated(deal);
    await fund(deal);
  }

  function setAction(key: string, state: ActionState) {
    setActions((a) => ({ ...a, [key]: state }));
  }

  async function onApprove(leg: ScopedLeg, digest: string) {
    if (!view || !signer) return;
    const key = `approve-${leg.legIndex}-${digest}`;
    setAction(key, { pending: true });
    try {
      const out = await chainOps.approveTransfer({
        signer,
        config: chain,
        dealIdBytes32: view.dealIdBytes32,
        legIndex: leg.legIndex,
        transferDigest: digest,
      });
      setAction(key, { txHash: out.txHash });
      await loadDeal(view.dealId);
    } catch (err) {
      setAction(key, { error: err instanceof Error ? err.message : "Approval failed" });
    }
  }

  async function onGrant(leg: ScopedLeg) {
    if (!view || !signer) return;
    const key = `grant-${leg.legIndex}`;
    setAction(key, { pending: true });
    try {
      const out = await chainOps.grantMandate({
        signer,
        config: chain,
        dealIdBytes32: view.dealIdBytes32,
        holder: holderInputs[leg.legIndex] ?? "",
        legIndex: leg.legIndex,
        maxAmountBaseUnits: leg.amountBaseUnits,
        expiresAt: view.expiresAt,
      });
      setAction(key, { txHash: out.txHash });
    } catch (err) {
      setAction(key, { error: err instanceof Error ? err.message : "Granting the mandate failed" });
    }
  }

  async function onClaim(leg: ScopedLeg) {
    if (!view || !signer || !leg.stealthEnvelope) return;
    const key = `claim-${leg.legIndex}`;
    setAction(key, { pending: true });
    try {
      const claim = {
        dealIdBytes32: view.dealIdBytes32,
        legIndex: leg.legIndex,
        stealthAddress: leg.stealthEnvelope.stealthAddress,
        amountBaseUnits: leg.amountBaseUnits,
        salt: leg.stealthEnvelope.salt,
        deadline: Math.floor(now() / 1000) + CLAIM_WINDOW_SECONDS,
      };
      const { signature } = await chainOps.signClaim({ signer, config: chain, claim });
      const out = await client().relayClaim(view.dealId, {
        legIndex: claim.legIndex,
        stealthAddress: claim.stealthAddress,
        amountBaseUnits: claim.amountBaseUnits,
        salt: claim.salt,
        deadline: claim.deadline,
        signature,
      });
      setAction(key, { txHash: out.txHash });
    } catch (err) {
      setAction(key, { error: err instanceof Error ? err.message : "Claim failed" });
    }
  }

  async function onReceipt(leg: ScopedLeg) {
    if (!view) return;
    const key = `receipt-${leg.legIndex}`;
    setAction(key, { pending: true });
    try {
      const json = await client().getReceipt(view.dealId, leg.legIndex);
      setReceipt({ legIndex: leg.legIndex, json: JSON.stringify(json, null, 2) });
      setAction(key, {});
    } catch (err) {
      setAction(key, { error: err instanceof Error ? err.message : "Could not load the receipt" });
    }
  }

  const ready = Boolean(signer && baseUrl.trim() && apiKey && dealId.trim()) && !loading;
  const canWrite = Boolean(signer && baseUrl.trim() && apiKey);
  const settled = view ? view.legs.filter((l) => l.settledTxHash).length : 0;
  const viewer = view?.viewerAddress.toLowerCase();

  function status(key: string) {
    const a = actions[key];
    if (!a) return null;
    if (a.pending) return <span className="app-status">Waiting for wallet…</span>;
    if (a.error) return <span role="alert" className="app-error">{a.error}</span>;
    if (a.txHash) return <span className="app-status">Done. Tx {a.txHash}</span>;
    return null;
  }

  return (
    <main className="container app-page">
      <h1>Your deal, scoped to you</h1>
      <p className="app-note">
        The API key stays in this page's memory. It is not saved, and a reload clears it. Each API request is signed by your wallet,
        so the wallet will ask you to sign. This page never sees a private key.
      </p>

      <form className="app-form" onSubmit={(e) => e.preventDefault()}>
        <label>
          API URL
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} inputMode="url" autoComplete="off" />
        </label>
        <label>
          API key
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
        </label>
        <label>
          Network
          <select value={network} onChange={(e) => selectNetwork(e.target.value as NetworkKey)}>
            <option value="testnet">{NETWORKS.testnet.label}</option>
            <option value="mainnet">{NETWORKS.mainnet.label}</option>
          </select>
        </label>
        <label>
          Chain ID
          <input value={String(chain.chainId)} onChange={(e) => setChain({ ...chain, chainId: Number(e.target.value) || 0 })} inputMode="numeric" />
        </label>
        <label>
          Vault address
          <input value={chain.vault} onChange={(e) => setChain({ ...chain, vault: e.target.value.trim() })} autoComplete="off" />
        </label>
        <label>
          QUSDC address
          <input value={chain.token} onChange={(e) => setChain({ ...chain, token: e.target.value.trim() })} autoComplete="off" />
        </label>
        <div className="app-wallet">
          <button type="button" className="btn btn-outline" onClick={onConnect}>
            Connect wallet
          </button>
          {address && <span>Connected {shortHex(address)}</span>}
        </div>
        <label>
          Deal ID
          <input value={dealId} onChange={(e) => setDealId(e.target.value)} autoComplete="off" />
        </label>
        <button type="button" className="btn btn-dark" disabled={!ready} onClick={() => loadDeal(dealId)}>
          Load deal
        </button>
      </form>

      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}

      <section aria-label="Create and fund a deal" className="app-create">
        <h2>Create and fund a deal</h2>
        <p className="app-note">
          Originators only. This creates the deal on the API, then asks your wallet to approve QUSDC and fund the vault. Funding moves
          real QUSDC on the selected network.
        </p>
        <label className="app-json">
          Deal JSON
          <textarea value={dealJson} onChange={(e) => setDealJson(e.target.value)} rows={14} spellCheck={false} />
        </label>
        <button type="button" className="btn btn-dark" disabled={!canWrite || createState.pending} onClick={onCreateAndFund}>
          Create and fund
        </button>
        {created && createState.error && (
          <button type="button" className="btn btn-outline" onClick={() => fund(created)}>
            Retry fund
          </button>
        )}
        {createState.pending && <p className="app-status">Working…</p>}
        {createState.error && (
          <p role="alert" className="app-error">
            {createState.error}
          </p>
        )}
        {createState.fundTxHash && <p className="app-status">Funded. Tx {createState.fundTxHash}</p>}
      </section>

      {view && (
        <section aria-label="Scoped deal view" className="app-view">
          <h2>
            {view.dealId} <span className="badge">{view.status}</span>
          </h2>
          <p>
            {settled} of {view.legs.length} legs settled. Expires {new Date(view.expiresAt * 1000).toISOString().slice(0, 10)}.
            Deal root {shortHex(view.dealRoot)}.
          </p>
          <table>
            <thead>
              <tr>
                <th>Leg</th>
                <th>Title</th>
                <th>Your role</th>
                <th>Amount</th>
                <th>Approvals needed</th>
                <th>Terms you can see</th>
                <th>Payout tx</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {view.legs.map((leg) => {
                const canApprove = leg.role === "APPROVER" || leg.role === "ORIGINATOR";
                const canClaim = leg.role === "ACTOR" && Boolean(leg.stealthEnvelope) && !leg.settledTxHash;
                const claimKey = `claim-${leg.legIndex}`;
                return (
                  <tr key={leg.legIndex}>
                    <td>{leg.legIndex}</td>
                    <td>{leg.title}</td>
                    <td>{ROLE_LABEL[leg.role]}</td>
                    <td>{formatQusdc(leg.amountBaseUnits)}</td>
                    <td>{leg.approvalThreshold}</td>
                    <td>
                      {Object.keys(leg.terms).length === 0
                        ? "None"
                        : Object.entries(leg.terms)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(", ")}
                    </td>
                    <td>{leg.settledTxHash ? shortHex(leg.settledTxHash) : "Not settled"}</td>
                    <td className="app-actions">
                      {leg.role === "ORIGINATOR" && (
                        <div>
                          <label>
                            Mandate holder for leg {leg.legIndex}
                            <input
                              value={holderInputs[leg.legIndex] ?? ""}
                              onChange={(e) => setHolderInputs((h) => ({ ...h, [leg.legIndex]: e.target.value.trim() }))}
                              autoComplete="off"
                            />
                          </label>{" "}
                          <button
                            type="button"
                            className="btn btn-outline"
                            disabled={!holderInputs[leg.legIndex]}
                            onClick={() => onGrant(leg)}
                          >
                            Grant mandate
                          </button>{" "}
                          {status(`grant-${leg.legIndex}`)}
                        </div>
                      )}
                      {canApprove &&
                        (leg.transferApprovals ?? [])
                          .filter((t) => !t.approvedBy.some((a) => a.toLowerCase() === viewer))
                          .map((t) => {
                            const key = `approve-${leg.legIndex}-${t.transferDigest}`;
                            return (
                              <div key={t.transferDigest}>
                                <button type="button" className="btn btn-outline" onClick={() => onApprove(leg, t.transferDigest)}>
                                  Approve transfer {shortHex(t.transferDigest)}
                                </button>{" "}
                                {status(key)}
                              </div>
                            );
                          })}
                      {canApprove && (
                        <div>
                          <label>
                            Transfer digest for leg {leg.legIndex}
                            <input
                              value={digestInputs[leg.legIndex] ?? ""}
                              onChange={(e) => setDigestInputs((d) => ({ ...d, [leg.legIndex]: e.target.value.trim() }))}
                              autoComplete="off"
                            />
                          </label>{" "}
                          <button
                            type="button"
                            className="btn btn-outline"
                            disabled={!digestInputs[leg.legIndex]}
                            onClick={() => onApprove(leg, digestInputs[leg.legIndex])}
                          >
                            Approve entered digest
                          </button>{" "}
                          {status(`approve-${leg.legIndex}-${digestInputs[leg.legIndex] ?? ""}`)}
                        </div>
                      )}
                      {canClaim && (
                        <div>
                          <button type="button" className="btn btn-outline" onClick={() => onClaim(leg)}>
                            Claim payout
                          </button>{" "}
                          {status(claimKey)}
                          {actions[claimKey]?.txHash && (
                            <p className="app-note">The payout amount and destination are public on chain.</p>
                          )}
                        </div>
                      )}
                      <div>
                        <button type="button" className="btn btn-outline" onClick={() => onReceipt(leg)}>
                          Receipt
                        </button>{" "}
                        {status(`receipt-${leg.legIndex}`)}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {receipt && (
            <pre data-testid="receipt-json" aria-label={`Receipt for leg ${receipt.legIndex}`}>
              {receipt.json}
            </pre>
          )}
        </section>
      )}
    </main>
  );
}
