import { useState } from "react";
import { Link } from "react-router-dom";
import type { CreateDealInput, CreateDealResponse } from "../../api/client";
import { useSession } from "../session";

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
  const [dealJson, setDealJson] = useState(() => dealTemplate(s.now()));
  const [created, setCreated] = useState<CreateDealResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fundTx, setFundTx] = useState("");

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
    try {
      const parsed: unknown = JSON.parse(dealJson);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
      input = parsed as CreateDealInput;
    } catch {
      setError("The deal must be valid JSON (an object).");
      return;
    }
    setPending(true);
    setError("");
    setFundTx("");
    let deal: CreateDealResponse;
    try {
      deal = await s.client().createDeal(input, `charta-${s.now()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the deal");
      setPending(false);
      return;
    }
    setCreated(deal);
    await fund(deal);
  }

  return (
    <section>
      <h1>New deal</h1>
      <p className="app-note">
        Originators only. This creates the deal on the API, then asks your wallet to approve QUSDC and fund the vault. Funding moves real
        QUSDC on the selected network. Stay on this page until funding finishes: only the create response carries what the vault needs.
      </p>
      <div className="app-form app-form-wide">
        <label className="app-json">
          Deal JSON
          <textarea value={dealJson} onChange={(e) => setDealJson(e.target.value)} rows={16} spellCheck={false} />
        </label>
        <div className="app-row">
          <button type="button" className="btn btn-dark" disabled={pending} onClick={onCreateAndFund}>
            Create and fund
          </button>
          {created && error && !fundTx && (
            <button type="button" className="btn btn-outline" disabled={pending} onClick={() => fund(created)}>
              Retry fund
            </button>
          )}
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
          <p className="app-status">Funded. Tx {fundTx}</p>
          <Link className="btn btn-dark" to={`/app/deals/${encodeURIComponent(created.dealId)}`}>
            Open deal
          </Link>
        </div>
      )}
    </section>
  );
}
