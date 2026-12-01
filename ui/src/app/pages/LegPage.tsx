import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ScopedDealView, ScopedLeg } from "../../api/client";
import { ROLE_LABEL, formatQusdc, shortHex } from "../format";
import { Copyable } from "../Copyable";
import { useSession } from "../session";
import { useOpenedLegs } from "../useOpenedLegs";

const CLAIM_WINDOW_SECONDS = 3600;

interface ActionState {
  pending?: boolean;
  error?: string;
  txHash?: string;
}

function Status({ state }: { state?: ActionState }) {
  if (!state) return null;
  if (state.pending) return <p className="app-status">Waiting for the wallet</p>;
  if (state.error)
    return (
      <p role="alert" className="app-error">
        {state.error}
      </p>
    );
  if (state.txHash)
    return (
      <p className="app-status">
        Done. Tx <Copyable value={state.txHash} label="transaction" kind="tx" />
      </p>
    );
  return null;
}

export function LegPage() {
  const { id = "", n = "" } = useParams();
  const s = useSession();
  const [view, setView] = useState<ScopedDealView | null>(null);
  const [error, setError] = useState("");
  const [actions, setActions] = useState<Record<string, ActionState>>({});
  const [holder, setHolder] = useState("");
  const [digest, setDigest] = useState("");
  const [receipt, setReceipt] = useState("");
  const openedLegs = useOpenedLegs(view, s.address, s.noteKeyRing);

  useEffect(() => {
    let live = true;
    s.loadDeal(id)
      .then((v) => live && setView(v))
      .catch((err) => live && setError(err instanceof Error ? err.message : "Could not load the deal"));
    return () => {
      live = false;
    };
  }, [id, s.loadDeal]); // eslint-disable-line react-hooks/exhaustive-deps

  const back = (
    <Link to={`/app/deals/${encodeURIComponent(id)}`}>Back to deal</Link>
  );

  if (error)
    return (
      <section>
        <p role="alert" className="app-error">
          {error}
        </p>
        {back}
      </section>
    );
  if (!view) return <p className="app-status">Loading the leg</p>;

  const leg: ScopedLeg | undefined = view.legs.find((l) => String(l.legIndex) === n);
  if (!leg)
    return (
      <section>
        <p role="alert" className="app-error">
          Leg {n} is not part of what your wallet can see.
        </p>
        {back}
      </section>
    );

  const viewer = view.viewerAddress.toLowerCase();
  const opened = openedLegs[leg.legIndex];
  const legTitle = opened?.state === "open" && opened.title ? opened.title : leg.title;
  const legTerms = opened?.state === "open" ? opened.terms : leg.terms;
  const canApprove = leg.role === "APPROVER" || leg.role === "ORIGINATOR";
  const canClaim = leg.role === "ACTOR" && Boolean(leg.stealthEnvelope) && !leg.settledTxHash;

  function set(key: string, state: ActionState) {
    setActions((a) => ({ ...a, [key]: state }));
  }

  async function run(key: string, fn: () => Promise<string | undefined>, fallback: string, refresh = false) {
    set(key, { pending: true });
    try {
      const txHash = await fn();
      set(key, { txHash });
      if (refresh) setView(await s.loadDeal(id, true));
    } catch (err) {
      set(key, { error: err instanceof Error ? err.message : fallback });
    }
  }

  const approve = (d: string) =>
    run(
      `approve-${d}`,
      async () =>
        (
          await s.chainOps.approveTransfer({
            signer: s.signer!,
            config: s.chain,
            dealIdBytes32: view.dealIdBytes32,
            legIndex: leg.legIndex,
            transferDigest: d,
          })
        ).txHash,
      "Approval failed",
      true
    );

  const grant = () =>
    run(
      "grant",
      async () =>
        (
          await s.chainOps.grantMandate({
            signer: s.signer!,
            config: s.chain,
            dealIdBytes32: view.dealIdBytes32,
            holder,
            legIndex: leg.legIndex,
            maxAmountBaseUnits: leg.amountBaseUnits,
            expiresAt: view.expiresAt,
          })
        ).txHash,
      "Granting the mandate failed"
    );

  const claim = () =>
    run(
      "claim",
      async () => {
        const env = leg.stealthEnvelope!;
        const request = {
          dealIdBytes32: view.dealIdBytes32,
          legIndex: leg.legIndex,
          stealthAddress: env.stealthAddress,
          amountBaseUnits: leg.amountBaseUnits,
          salt: env.salt,
          deadline: Math.floor(s.now() / 1000) + CLAIM_WINDOW_SECONDS,
        };
        const { signature } = await s.chainOps.signClaim({ signer: s.signer!, config: s.chain, claim: request });
        const out = await s.client().relayClaim(view.dealId, {
          legIndex: request.legIndex,
          stealthAddress: request.stealthAddress,
          amountBaseUnits: request.amountBaseUnits,
          salt: request.salt,
          deadline: request.deadline,
          signature,
        });
        return out.txHash;
      },
      "Claim failed"
    );

  const showReceipt = async () => {
    set("receipt", { pending: true });
    try {
      const json = await s.client().getReceipt(view.dealId, leg.legIndex);
      setReceipt(JSON.stringify(json, null, 2));
      set("receipt", {});
    } catch (err) {
      set("receipt", { error: err instanceof Error ? err.message : "Could not load the receipt" });
    }
  };

  const open = (leg.transferApprovals ?? []).filter((t) => !t.approvedBy.some((a) => a.toLowerCase() === viewer));

  return (
    <section>
      <p>{back}</p>
      <h1>
        Leg {leg.legIndex}: {legTitle}
      </h1>
      <div className="stat-cards">
        <div className="stat-card">
          <span className="stat-label">Your role</span>
          <span className="pill pill-accent">{ROLE_LABEL[leg.role]}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Amount</span>
          <span className="stat-num num">{formatQusdc(leg.amountBaseUnits)}</span>
          <span className="stat-hint">QUSDC</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Approvals needed</span>
          <span className="stat-num">{leg.approvalThreshold}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Payout</span>
          {leg.settledTxHash ? (
            <>
              <span className="pill pill-ok">Settled</span>
              <Copyable value={leg.settledTxHash} label="payout transaction" kind="tx" />
            </>
          ) : (
            <span className="pill pill-muted">Not settled</span>
          )}
        </div>
      </div>

      <h2>Terms you can see</h2>
      {opened?.state === "locked" && <p className="app-note">These terms are sealed. Create your note key on the Transfers page to read them.</p>}
      {opened?.state === "failed" && <p className="app-note">These terms are sealed to a note key this device does not have. Import your backup, then reload.</p>}
      {Object.keys(legTerms).length === 0 ? (
        <p className="app-note">None</p>
      ) : (
        <dl className="app-terms">
          {Object.entries(legTerms).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}

      <h2>Actions</h2>
      <div className="app-actions">
        {leg.role === "ORIGINATOR" && (
          <div className="app-action">
            <label>
              Mandate holder
              <input value={holder} onChange={(e) => setHolder(e.target.value.trim())} autoComplete="off" />
            </label>
            <button type="button" className="btn btn-outline" disabled={!holder} onClick={grant}>
              Grant mandate
            </button>
            <Status state={actions.grant} />
          </div>
        )}

        {canApprove && (
          <div className="app-action">
            {open.map((t) => (
              <div key={t.transferDigest} className="app-row">
                <button type="button" className="btn btn-outline" onClick={() => approve(t.transferDigest)}>
                  Approve transfer {shortHex(t.transferDigest)}
                </button>
                <Status state={actions[`approve-${t.transferDigest}`]} />
              </div>
            ))}
            <label>
              Transfer digest
              <input value={digest} onChange={(e) => setDigest(e.target.value.trim())} autoComplete="off" />
            </label>
            <button type="button" className="btn btn-outline" disabled={!digest} onClick={() => approve(digest)}>
              Approve entered digest
            </button>
            <Status state={actions[`approve-${digest}`]} />
          </div>
        )}

        {canClaim && (
          <div className="app-action">
            <button type="button" className="btn btn-outline" onClick={claim}>
              Claim payout
            </button>
            <Status state={actions.claim} />
            {actions.claim?.txHash && <p className="app-note">The payout amount and destination are public on chain.</p>}
          </div>
        )}

        <div className="app-action">
          <button type="button" className="btn btn-outline" onClick={showReceipt}>
            Show receipt
          </button>
          <Status state={actions.receipt} />
          {receipt && (
            <pre data-testid="receipt-json" aria-label={`Receipt for leg ${leg.legIndex}`}>
              {receipt}
            </pre>
          )}
        </div>
      </div>
    </section>
  );
}
