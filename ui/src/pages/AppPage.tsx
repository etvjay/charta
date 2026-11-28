import { useState } from "react";
import { ChartaClient, type RequestSigner, type ScopedDealView, type ScopedLeg } from "../api/client";
import { createQieBrowserProvider, discoverQieProvider } from "../wallet/qieWallet";

interface ClientLike {
  getView(dealId: string): Promise<ScopedDealView>;
}

interface AppPageProps {
  makeClient?: (config: { baseUrl: string; apiKey: string; signer: RequestSigner }) => ClientLike;
  connectWallet?: () => Promise<RequestSigner>;
}

const ROLE_LABEL: Record<ScopedLeg["role"], string> = {
  ORIGINATOR: "Originator",
  ACTOR: "Actor",
  APPROVER: "Approver",
  OBSERVER: "Observer",
};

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

async function defaultConnectWallet(): Promise<RequestSigner> {
  const provider = await discoverQieProvider();
  if (!provider) throw new Error("QIE Wallet not found. Install it or open this page in a browser that has it.");
  await provider.request({ method: "eth_requestAccounts" });
  return createQieBrowserProvider(provider).getSigner();
}

const defaultMakeClient: NonNullable<AppPageProps["makeClient"]> = (config) => new ChartaClient(config);

export function AppPage({ makeClient = defaultMakeClient, connectWallet = defaultConnectWallet }: AppPageProps) {
  const [baseUrl, setBaseUrl] = useState("http://localhost:8080");
  const [apiKey, setApiKey] = useState("");
  const [dealId, setDealId] = useState("");
  const [signer, setSigner] = useState<RequestSigner | null>(null);
  const [address, setAddress] = useState("");
  const [view, setView] = useState<ScopedDealView | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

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

  async function onLoad() {
    if (!signer) return;
    setError("");
    setView(null);
    setLoading(true);
    try {
      setView(await makeClient({ baseUrl, apiKey, signer }).getView(dealId.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the deal");
    } finally {
      setLoading(false);
    }
  }

  const ready = Boolean(signer && baseUrl.trim() && apiKey && dealId.trim()) && !loading;
  const settled = view ? view.legs.filter((l) => l.settledTxHash).length : 0;

  return (
    <main className="container app-page">
      <h1>Your deal, scoped to you</h1>
      <p className="app-note">
        The API key stays in this page's memory. It is not saved, and a reload clears it. Each request is signed by your wallet,
        so the wallet will ask you to sign.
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
        <button type="button" className="btn btn-dark" disabled={!ready} onClick={onLoad}>
          Load deal
        </button>
      </form>

      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}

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
              </tr>
            </thead>
            <tbody>
              {view.legs.map((leg) => (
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
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
