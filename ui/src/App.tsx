import { useEffect, useState } from "react";
import {
  discoverQieProvider,
  switchToQieNetwork,
  type Eip1193Provider,
} from "./wallet/qieWallet";

type DemoRole = "ORIGINATOR" | "SUPPLIER" | "FREIGHT_OBSERVER";

interface LegPreview {
  legIndex: number;
  title: string;
  role: string;
  amountQusdc: string;
  threshold: string;
  visibleTerms: Record<string, string>;
  redactedTerms: string[];
  stealthAddress: string;
}

const DEMO_VIEWS: Record<DemoRole, LegPreview[]> = {
  ORIGINATOR: [
    {
      legIndex: 0,
      title: "Primary Component Supply",
      role: "ORIGINATOR",
      amountQusdc: "10,000.000000 QUSDC",
      threshold: "1-of-1",
      visibleTerms: {
        netPayout: "10000.00 QUSDC",
        unitPrice: "100.00 QUSDC",
        internalMargin: "18.5%",
        deliveryPort: "Rotterdam",
      },
      redactedTerms: [],
      stealthAddress: "0xStealth0... (Originator does not hold spend key)",
    },
    {
      legIndex: 1,
      title: "Ocean Freight & Customs",
      role: "ORIGINATOR",
      amountQusdc: "5,000.000000 QUSDC",
      threshold: "2-of-2",
      visibleTerms: {
        netPayout: "5000.00 QUSDC",
        unitPrice: "5000.00 QUSDC",
        internalMargin: "12.0%",
        deliveryPort: "Rotterdam",
      },
      redactedTerms: [],
      stealthAddress: "0xStealth1... (Originator does not hold spend key)",
    },
  ],
  SUPPLIER: [
    {
      legIndex: 0,
      title: "Primary Component Supply",
      role: "ACTOR (supplier.qie)",
      amountQusdc: "10,000.000000 QUSDC",
      threshold: "1-of-1",
      visibleTerms: {
        netPayout: "10000.00 QUSDC",
        unitPrice: "100.00 QUSDC",
        deliveryPort: "Rotterdam",
      },
      redactedTerms: ["internalMargin"],
      stealthAddress: "0xECDH_Derived_OneTime_Stealth_Leg0",
    },
  ],
  FREIGHT_OBSERVER: [
    {
      legIndex: 1,
      title: "Ocean Freight & Customs",
      role: "OBSERVER (auditor.qie)",
      amountQusdc: "5,000.000000 QUSDC",
      threshold: "2-of-2",
      visibleTerms: {
        netPayout: "5000.00 QUSDC",
        deliveryPort: "Rotterdam",
      },
      redactedTerms: ["unitPrice", "internalMargin", "stealthEnvelope"],
      stealthAddress: "REDACTED_FOR_ROLE",
    },
  ],
};

export function App() {
  const [provider, setProvider] = useState<Eip1193Provider | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [walletNotice, setWalletNotice] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<DemoRole>("SUPPLIER");

  useEffect(() => {
    let activeProvider: Eip1193Provider | null = null;
    const onAccountsChanged = (accounts: unknown) => {
      const list = Array.isArray(accounts) ? (accounts as string[]) : [];
      // QIE Wallet does not emit `disconnect`; empty accountsChanged([]) means disconnected.
      setAccount(list[0] ?? null);
    };
    const onChainChanged = (hexChainId: unknown) => {
      if (typeof hexChainId === "string") {
        setChainId(Number.parseInt(hexChainId, 16));
      }
    };

    discoverQieProvider().then((p) => {
      if (!p) return;
      activeProvider = p;
      setProvider(p);
      p.on("accountsChanged", onAccountsChanged);
      p.on("chainChanged", onChainChanged);
      p.request({ method: "eth_chainId" })
        .then((id) => {
          if (typeof id === "string") setChainId(Number.parseInt(id, 16));
        })
        .catch(() => {});
    });

    return () => {
      if (activeProvider) {
        activeProvider.removeListener("accountsChanged", onAccountsChanged);
        activeProvider.removeListener("chainChanged", onChainChanged);
      }
    };
  }, []);

  function formatWalletError(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (typeof err === "object" && err !== null && "message" in err) {
      return String((err as { message: unknown }).message);
    }
    return String(err);
  }

  async function handleConnect() {
    setWalletNotice(null);
    if (!provider) {
      setWalletNotice("QIE Wallet not detected. Install QIE Wallet extension (me.qiewallet) and serve over https:// or http://localhost.");
      return;
    }
    try {
      const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
      setAccount(accounts[0] ?? null);
    } catch (err) {
      setWalletNotice(formatWalletError(err));
    }
  }

  async function handleSwitch(target: "mainnet" | "testnet") {
    setWalletNotice(null);
    if (!provider) {
      setWalletNotice("QIE Wallet not detected. Install QIE Wallet extension (me.qiewallet) and serve over https:// or http://localhost.");
      return;
    }
    try {
      await switchToQieNetwork(provider, target);
    } catch (err) {
      setWalletNotice(formatWalletError(err));
    }
  }

  const visibleLegs = DEMO_VIEWS[activeRole];

  return (
    <div className="container">
      <header className="topbar">
        <div>
          <h1 className="title">QIE Scoped Deal Sheet &amp; Confidential Settlement</h1>
          <p className="subtitle">
            One canonical transaction · Role-scoped subtransaction views · Hybrid stealth QUSDC (6 decimals)
          </p>
        </div>
        <div className="row">
          {account ? (
            <span className="badge mono">
              {account.slice(0, 6)}...{account.slice(-4)} (Chain {chainId ?? "?"})
            </span>
          ) : (
            <button className="btn btn-primary" onClick={handleConnect}>
              Connect QIE Wallet
            </button>
          )}
          <button className="btn" onClick={() => handleSwitch("mainnet")}>
            QIE Mainnet (1990)
          </button>
          <button className="btn" onClick={() => handleSwitch("testnet")}>
            QIE Testnet (1983)
          </button>
        </div>
      </header>

      {walletNotice && <div className="notice">{walletNotice}</div>}

      <section className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <strong>Active Subtransaction Role View</strong>{" "}
            <span className="badge">Static Demo Fixture — Simulated Scoped Views (No Live API Connected)</span>
            <div className="subtitle">
              Switch counterparties to preview how `GET /api/deals/:id/view` projects only authorized legs and strips redacted fields.
            </div>
          </div>
          <div className="row">
            {(["ORIGINATOR", "SUPPLIER", "FREIGHT_OBSERVER"] as DemoRole[]).map((role) => (
              <button
                key={role}
                className={`btn ${activeRole === role ? "btn-active" : ""}`}
                onClick={() => setActiveRole(role)}
              >
                {role}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid">
        {visibleLegs.map((leg) => (
          <section key={leg.legIndex} className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <strong>
                Leg #{leg.legIndex}: {leg.title}
              </strong>
              <span className="badge">{leg.role}</span>
            </div>
            <table>
              <tbody>
                <tr>
                  <th>Settlement</th>
                  <td>{leg.amountQusdc}</td>
                </tr>
                <tr>
                  <th>Authority</th>
                  <td>M-of-N: {leg.threshold}</td>
                </tr>
                <tr>
                  <th>Stealth Target</th>
                  <td className="mono">{leg.stealthAddress}</td>
                </tr>
                {Object.entries(leg.visibleTerms).map(([k, v]) => (
                  <tr key={k}>
                    <th>{k}</th>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {leg.redactedTerms.length > 0 && (
              <p className="redacted" style={{ marginTop: 10, marginBottom: 0 }}>
                Redacted from this role: {leg.redactedTerms.join(", ")}
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
