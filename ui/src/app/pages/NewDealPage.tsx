import { useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import type { CreateDealInput, CreateDealResponse } from "../../api/client";
import { buildDeal, emptyForm, emptyLeg, toBaseUnits, type DealForm, type LegForm } from "../dealForm";
import { Copyable } from "../Copyable";
import { useSession } from "../session";
import { sealDeal } from "../sealedTerms";
import { formatQusdc, shortHex } from "../format";

const STEPS = ["Deal", "Legs", "Review"];
const SLUGS = ["deal", "legs", "review"];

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

export function NewDealPage() {
  const s = useSession();
  const [form, setForm] = useState<DealForm>(() => emptyForm(s.now()));
  const [jsonMode, setJsonMode] = useState(false);
  const [dealJson, setDealJson] = useState(() => dealTemplate(s.now()));
  const [created, setCreated] = useState<CreateDealResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fundTx, setFundTx] = useState("");
  const [seal, setSeal] = useState(false);
  const params = useParams();
  const navigate = useNavigate();
  const step = SLUGS.indexOf(params.step ?? "deal");
  const [reached, setReached] = useState(0);
  const setStep = (i: number) => {
    setReached((r) => Math.max(r, i));
    navigate(`/app/deals/new/${SLUGS[i]}`);
  };

  const setLeg = (i: number, patch: Partial<LegForm>) =>
    setForm((f) => ({ ...f, legs: f.legs.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));

  function next() {
    setError("");
    if (step === 0) {
      if (!form.dealId.trim()) return setError("Enter a deal ID.");
      const days = Number(form.expiresInDays);
      if (!Number.isFinite(days) || days <= 0) return setError("Expiry must be a number of days above zero.");
    } else {
      const built = buildDeal(form, s.now());
      if (!built.deal) return setError(built.error ?? "Check the deal details.");
    }
    setStep(step + 1);
  }

  function toggleJson() {
    setError("");
    if (!jsonMode) {
      const { deal } = buildDeal(form, s.now());
      setDealJson(deal ? JSON.stringify(deal, null, 2) : dealTemplate(s.now()));
    }
    setJsonMode(!jsonMode);
  }

  async function fund(deal: CreateDealResponse) {
    setPending(true);
    setError("");
    try {
      const out = await s.chainOps.fundDeal({ signer: s.signer!, config: s.chain, deal });
      setFundTx(out.fundTxHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Funding failed");
    } finally {
      setPending(false);
    }
  }

  async function onCreateAndFund() {
    let input: CreateDealInput;
    if (jsonMode) {
      try {
        const parsed: unknown = JSON.parse(dealJson);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
        input = parsed as CreateDealInput;
      } catch {
        setError("The deal must be valid JSON (an object).");
        return;
      }
    } else {
      const built = buildDeal(form, s.now());
      if (!built.deal) {
        setError(built.error ?? "Check the deal details.");
        return;
      }
      input = built.deal;
    }
    setPending(true);
    setError("");
    setFundTx("");
    if (seal) {
      if (!s.noteKey) {
        setError("Create your note key on the Transfers page first. Sealed terms are encrypted to it.");
        setPending(false);
        return;
      }
      try {
        input = await sealDeal(input, { address: s.address, noteKey: s.noteKey.publicKey }, (w) => s.transferOps.noteKeyFor({ config: s.chain, wallet: w }));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not seal the terms");
        setPending(false);
        return;
      }
    }
    let deal: CreateDealResponse;
    try {
      deal = await s.client().createDeal(input, `charta-${s.now()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the deal");
      setPending(false);
      return;
    }
    setCreated(deal);
    s.remember(deal.dealId);
    await fund(deal);
  }

  // A refresh or a pasted link to a later step has no form data behind it, so start again at the first step.
  if (step < 0 || step > reached) return <Navigate to="/app/deals/new/deal" replace />;

  return (
    <section>
      <h1>New deal</h1>
      <p className="app-note">
        For originators. Creating a deal registers it with the API. Funding then asks your wallet to approve QUSDC and deposit it into the
        vault. This moves real QUSDC on the selected network. Stay on this page until funding finishes.
      </p>

      <div className="app-form app-form-wide">
        {!jsonMode && (
          <ol className="wizard-steps" aria-label="Steps">
            {STEPS.map((label, i) => (
              <li key={label} className={i === step ? "now" : i < step ? "done" : ""} aria-current={i === step ? "step" : undefined}>
                <span className="pill">{i + 1}. {label}</span>
              </li>
            ))}
          </ol>
        )}
        {jsonMode ? (
          <label className="app-json">
            Deal JSON
            <textarea value={dealJson} onChange={(e) => setDealJson(e.target.value)} rows={16} spellCheck={false} />
          </label>
        ) : step === 0 ? (
          <fieldset>
            <legend>Deal</legend>
            <label>
              Deal ID
              <input value={form.dealId} onChange={(e) => setForm({ ...form, dealId: e.target.value })} autoComplete="off" />
            </label>
            <label>
              Expires in (days)
              <input value={form.expiresInDays} inputMode="decimal" onChange={(e) => setForm({ ...form, expiresInDays: e.target.value })} />
            </label>
          </fieldset>
        ) : step === 1 ? (
          <>
            {form.legs.map((l, i) => (
              <fieldset key={i}>
                <legend>Leg {i + 1}</legend>
                <label>
                  Title
                  <input value={l.title} onChange={(e) => setLeg(i, { title: e.target.value })} autoComplete="off" />
                </label>
                <label>
                  Supplier wallet
                  <input value={l.supplier} onChange={(e) => setLeg(i, { supplier: e.target.value })} autoComplete="off" placeholder="0x…" />
                </label>
                <label>
                  Supplier spending key
                  <input value={l.spendingKey} onChange={(e) => setLeg(i, { spendingKey: e.target.value })} autoComplete="off" placeholder="Uncompressed public key, 0x04…" />
                </label>
                <label>
                  Amount (QUSDC)
                  <input value={l.amount} inputMode="decimal" onChange={(e) => setLeg(i, { amount: e.target.value })} />
                </label>
                <label>
                  Approver wallets
                  <input value={l.approvers} onChange={(e) => setLeg(i, { approvers: e.target.value })} autoComplete="off" placeholder="0x…, separate several with commas" />
                </label>
                <label>
                  Approvals needed
                  <input value={l.approvalsNeeded} inputMode="numeric" onChange={(e) => setLeg(i, { approvalsNeeded: e.target.value })} />
                </label>
                <label>
                  Terms
                  <textarea value={l.terms} rows={3} onChange={(e) => setLeg(i, { terms: e.target.value })} placeholder={"One per line, like\nIncoterms: FOB"} />
                </label>
                {form.legs.length > 1 && (
                  <button type="button" className="btn btn-outline" onClick={() => setForm({ ...form, legs: form.legs.filter((_, j) => j !== i) })}>
                    Remove leg {i + 1}
                  </button>
                )}
              </fieldset>
            ))}
            <div className="app-row">
              <button type="button" className="btn btn-outline" disabled={form.legs.length >= 16} onClick={() => setForm({ ...form, legs: [...form.legs, emptyLeg()] })}>
                Add leg
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="app-card" aria-label="Review">
              <p>
                <strong>{form.dealId.trim()}</strong>, expires in {form.expiresInDays} days
              </p>
              <ul className="review-legs">
                {form.legs.map((l, i) => (
                  <li key={i}>
                    Leg {i + 1}: {l.title.trim()}, {l.amount.trim()} QUSDC to {shortHex(l.supplier.trim())}, {l.approvers.split(/[\s,]+/).filter(Boolean).length} approver(s)
                  </li>
                ))}
              </ul>
              <p>
                <strong>Total {formatQusdc(String(form.legs.reduce((sum, l) => sum + BigInt(toBaseUnits(l.amount) ?? "0"), 0n)))} QUSDC</strong>
              </p>
            </div>
            <label className="app-check">
              <input type="checkbox" checked={seal} onChange={(e) => setSeal(e.target.checked)} />
              Seal titles and terms. Only the roles on each leg can read them, and the operator stores ciphertext. Amounts, addresses and approvals stay readable by the operator. Every role needs a published note key.
            </label>
          </>
        )}
        {jsonMode && (
          <label className="app-check">
            <input type="checkbox" checked={seal} onChange={(e) => setSeal(e.target.checked)} />
            Seal titles and terms (every role needs a published note key)
          </label>
        )}
        <div className="app-row">
          {!jsonMode && step > 0 && (
            <button type="button" className="btn btn-outline" disabled={pending} onClick={() => { setError(""); setStep(step - 1); }}>
              Back
            </button>
          )}
          {!jsonMode && step < STEPS.length - 1 && (
            <button type="button" className="btn btn-dark" onClick={next}>
              Next
            </button>
          )}
          {(jsonMode || step === STEPS.length - 1) && (
            <button type="button" className="btn btn-dark" disabled={pending} onClick={onCreateAndFund}>
              Create and fund
            </button>
          )}
          {created && error && !fundTx && (
            <button type="button" className="btn btn-outline" disabled={pending} onClick={() => fund(created)}>
              Retry fund
            </button>
          )}
          <button type="button" className="app-link-btn" onClick={toggleJson}>
            {jsonMode ? "Use the form" : "Edit as JSON"}
          </button>
        </div>
      </div>
      {pending && <p className="app-status">Waiting for the wallet and the network</p>}
      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}
      {fundTx && created && (
        <div className="app-done">
          <p className="app-status">
            Funded. Tx <Copyable value={fundTx} label="funding transaction" kind="tx" />
          </p>
          <Link className="btn btn-dark" to={`/app/deals/${encodeURIComponent(created.dealId)}`}>
            Open deal
          </Link>
        </div>
      )}
    </section>
  );
}
