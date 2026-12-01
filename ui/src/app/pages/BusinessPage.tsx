import { useEffect, useState } from "react";
import type { BusinessProfile } from "../../api/client";
import { Copyable } from "../Copyable";
import { spendingPubKeyFromSigner } from "../spendingKey";
import { useSession } from "../session";

const QIE_ID = /^[a-z0-9][a-z0-9-]{1,61}\.qie$/;

export function BusinessPage() {
  const { client, signer, address } = useSession();
  const [qieId, setQieId] = useState("");
  const [legalName, setLegalName] = useState("");
  const [jurisdiction, setJurisdiction] = useState("");
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [issued, setIssued] = useState<{ keyId: string; rawApiKey: string } | null>(null);
  const [keys, setKeys] = useState<Array<{ keyId: string; role?: string; revoked?: boolean }>>([]);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");

  const typed = qieId.trim().toLowerCase();
  const id = typed && !typed.endsWith(".qie") ? typed + ".qie" : typed;
  const idOk = QIE_ID.test(id);
  const hint = !typed
    ? "Enter a name for your business, such as acme."
    : !idOk
      ? "Use 2 to 62 letters, numbers or hyphens, such as acme."
      : !legalName.trim()
        ? "Enter the legal name of the business."
        : jurisdiction.trim().length < 2
          ? "Enter the two-letter country code, such as SG."
          : "";
  const verified = Boolean(profile?.operatorVerifiedAt);
  const mine = profile !== null && profile.actorAddress.toLowerCase() === address.toLowerCase();

  async function look(name: string) {
    try {
      setProfile(await client().resolveQieId(name));
    } catch {
      setProfile(null);
    }
    setChecked(true);
  }

  // A lookup is a signed API call, so it only runs on a click. Typing never asks the wallet to sign.
  useEffect(() => {
    setProfile(null);
    setChecked(false);
  }, [id]);

  useEffect(() => {
    if (!verified || !mine) return;
    client()
      .listApiKeys()
      .then((r) => setKeys(r.keys))
      .catch(() => setKeys([]));
  }, [verified, mine, client]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const establish = () =>
    run(async () => {
      const spendingPubKey = await spendingPubKeyFromSigner(signer!);
      setProfile(await client().establishBusiness({ qieId: id, legalName: legalName.trim(), jurisdiction: jurisdiction.trim().toUpperCase(), spendingPubKey }));
    });

  const issue = () =>
    run(async () => {
      const k = await client().issueApiKey(address, id, "ORG_ADMIN");
      setIssued({ keyId: k.keyId, rawApiKey: k.rawApiKey });
      setKeys((await client().listApiKeys()).keys);
    });

  return (
    <section>
      <h1>Business</h1>
      <p className="app-note">
        Register your business under a .qie name, get it verified, then create an API key for your systems and agents. Your wallet signature is
        your login. A verifier reviews each business before it can receive payouts under a .qie name or issue keys.
      </p>
      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}

      <form className="app-form" onSubmit={(e) => { e.preventDefault(); void establish(); }}>
        <label>
          QIE ID
          <input value={qieId} onChange={(e) => setQieId(e.target.value)} placeholder="acme.qie" autoComplete="off" />
        </label>
        <label>
          Legal name
          <input value={legalName} onChange={(e) => setLegalName(e.target.value)} autoComplete="off" />
        </label>
        <label>
          Country code
          <input value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} placeholder="SG" maxLength={3} autoComplete="off" />
        </label>
        {typed && idOk && <p className="app-note">Will register as {id}</p>}
        {hint && <p className="app-note" role="note">{hint}</p>}
        <div className="app-row">
          <button type="submit" className="btn btn-dark" disabled={busy || !idOk || !legalName.trim() || jurisdiction.trim().length < 2 || (profile !== null && !mine)}>
            {profile && mine ? "Update details" : "Register business"}
          </button>
          <button type="button" className="btn btn-outline" disabled={busy || !idOk} onClick={() => void run(() => look(id))}>
            Check status
          </button>
        </div>
      </form>

      {checked && !profile && idOk && <p className="app-note">{id} is not registered yet.</p>}
      {profile && !mine && <p className="app-error">This QIE ID belongs to another wallet. Pick a different name.</p>}

      {profile && mine && (
        <div className="app-card" aria-label="Business status">
          <p>
            <strong>{profile.qieId}</strong> for {profile.legalName}{" "}
            <span className={`pill ${verified ? "pill-ok" : "pill-warn"}`}>{verified ? "Verified" : "Pending"}</span>
          </p>
          {verified ? (
            <p role="status">Verified. You can create API keys.</p>
          ) : (
            <p role="status">
              Waiting for a verifier. Changing the legal name, country, or key clears verification. You can already create and read deals with your wallet.
            </p>
          )}
          <div className="app-row">
            <button type="button" className="btn btn-dark" disabled={busy || !verified} onClick={() => void issue()}>
              Create API key
            </button>
          </div>
        </div>
      )}

      {issued && (
        <div className="app-card" role="status" aria-label="New API key">
          <p>Copy this key now. It is shown once and is not saved.</p>
          <Copyable value={issued.rawApiKey} label="API key" full />
          <p className="app-note">
            Use it as CHARTA_API_KEY with the SDK or MCP server, together with your wallet. A key is only valid with a signature from this wallet.
          </p>
        </div>
      )}

      {keys.length > 0 && (
        <ul className="app-list" aria-label="Your API keys">
          {keys.map((k) => (
            <li key={k.keyId}>
              <span className="mono">{k.keyId}</span>
              <span className="app-status">
                {k.role ?? ""}
                {k.revoked ? ", revoked" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
