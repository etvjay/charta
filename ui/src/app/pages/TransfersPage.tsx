import { useEffect, useMemo, useRef, useState } from "react";
import { Copyable } from "../Copyable";
import { formatQusdc } from "../format";
import { useSession } from "../session";
import { toBaseUnits } from "../dealForm";
import { decryptNote } from "../../transfers/notes";
import { zkFilesAvailable } from "../../transfers/prove";
import { refreshClaims, type ClaimRow } from "../../transfers/claims";
import { assertStableSigning } from "../../transfers/noteKey";
import { creatorDealsWithoutSecrets, recoverCreatorNotes } from "../../transfers/recovery";
import type { IncomingNote } from "../../transfers/incoming";
import type { Note } from "../../transfers/notes";
import type { Step } from "../../transfers/chain";
import { ClaimList } from "./ClaimList";

const STEP_TEXT: Record<Step, string> = {
  approve: "Approve QUSDC in your wallet",
  create: "Fund the deal in your wallet",
  mandate: "Grant yourself the right to move the note, in your wallet",
  encrypt: "Encrypting the new notes",
  "approve-transfer": "Approve this transfer in your wallet",
  prove: "Making the proof in this page. This takes about half a minute.",
  send: "Send the transfer in your wallet",
};

function NoteCard({ note, onSplit, onWithdraw, busy }: { note: Note; onSplit: (n: Note, amount: string, to: string, key: string) => void; onWithdraw: (n: Note) => void; busy: boolean }) {
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [key, setKey] = useState("");
  return (
    <li className="app-action">
      <p>
        <strong className="num">{formatQusdc(note.amountBaseUnits)}</strong> in deal <Copyable value={note.dealId} label="deal ID" />
      </p>
      <label>
        Amount to send (QUSDC)
        <input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        Recipient wallet
        <input value={to} onChange={(e) => setTo(e.target.value.trim())} autoComplete="off" placeholder="0x…" />
      </label>
      <label>
        Recipient note key
        <input value={key} onChange={(e) => setKey(e.target.value.trim())} autoComplete="off" placeholder="Their public note key, 0x02… or 0x03…" />
      </label>
      <button type="button" className="btn btn-dark" disabled={busy} onClick={() => onSplit(note, amount, to, key)}>
        Split and send
      </button>
      <p className="app-note">
        Or pay the whole note out as tokens to <Copyable value={note.stealthAddress} label="note address" />. The amount and the address become public. The wallet that
        created the deal needs a mandate for at least this amount.
      </p>
      <button type="button" className="btn btn-outline" disabled={busy} onClick={() => onWithdraw(note)}>
        Withdraw to tokens
      </button>
    </li>
  );
}

export function TransfersPage() {
  const s = useSession();
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("7");
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState("");
  const [txs, setTxs] = useState<string[]>([]);
  const [handoff, setHandoff] = useState<Note | null>(null);
  const [zkReady, setZkReady] = useState<boolean | null>(null);
  const [cipher, setCipher] = useState("");
  const [readOut, setReadOut] = useState("");
  const [claimRows, setClaimRows] = useState<ClaimRow[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [claimError, setClaimError] = useState("");
  const busy = step !== null;

  useEffect(() => {
    let live = true;
    void zkFilesAvailable().then((ok) => live && setZkReady(ok));
    return () => {
      live = false;
    };
  }, []);

  async function run(fn: () => Promise<void>) {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work");
    } finally {
      setStep(null);
    }
  }

  // Scan on connect, and again when the wallet, the network, or the note key changes.
  const scanKey = `${s.address}|${s.chain.chainId}|${s.noteKey?.publicKey ?? ""}`;
  const liveScanKey = useRef(scanKey);
  liveScanKey.current = scanKey;

  /** Reads the notes sent to this wallet. A read that ends after the wallet, network, or key changed is dropped. */
  async function scanForClaims() {
    if (!s.address || !s.noteKey) return;
    const key = scanKey;
    const reader = s.claimReader();
    setScanning(true);
    setClaimError("");
    try {
      const out = await refreshClaims({
        reader,
        chain: s.chain,
        wallet: s.address,
        noteKeyPrivateKey: s.noteKey.privateKey,
        nowSeconds: Math.floor(s.now() / 1000),
        scan: s.claimScan,
      });
      if (liveScanKey.current !== key) return;
      s.setClaimScan(out.scan);
      setClaimRows(out.rows);
      // Rebuilds the creator's first notes from the key. A note already in the list is not added twice.
      const recovered = await recoverCreatorNotes({ creator: s.address, noteKeyPrivateKey: s.noteKey.privateKey, funded: out.scan.funded, vault: reader });
      if (liveScanKey.current === key) s.addNotes(recovered);
    } catch (err) {
      if (liveScanKey.current === key) setClaimError(err instanceof Error ? err.message : "Could not read the chain for notes.");
    } finally {
      if (liveScanKey.current === key) setScanning(false);
    }
  }

  useEffect(() => {
    setClaimRows(null);
    void scanForClaims();
  }, [scanKey]);

  /** Deals made before the change. Their first note cannot be rebuilt from the key, so the page says so. */
  const legacyDeals = useMemo(
    () =>
      s.address && s.noteKey && s.claimScan !== null && s.claimScan.chainId === s.chain.chainId
        ? creatorDealsWithoutSecrets({ creator: s.address, noteKeyPrivateKey: s.noteKey.privateKey, funded: s.claimScan.funded })
        : [],
    [s.address, s.noteKey, s.claimScan, s.chain.chainId]
  );

  const makeKey = () => run(async () => s.createNoteKey());

  const create = () =>
    run(async () => {
      const units = toBaseUnits(amount);
      const d = Number(days);
      if (!units) throw new Error("The amount must be above zero, with at most 6 decimals.");
      if (!Number.isFinite(d) || d <= 0) throw new Error("Expiry must be a number of days above zero.");
      if (!s.noteKey) throw new Error("Create your note key first.");
      setTxs([]);
      setHandoff(null);
      await assertStableSigning(s.signer!);
      const out = await s.transferOps.createConfidentialDeal({
        signer: s.signer!,
        config: s.chain,
        amountBaseUnits: units,
        expiresAt: Math.floor(s.now() / 1000) + Math.round(d * 86400),
        noteKeyPrivateKey: s.noteKey.privateKey,
        onStep: setStep,
      });
      s.addNotes([out.note]);
      setTxs(out.txHashes);
    });

  const split = (note: Note, amt: string, to: string, recipientKey: string) =>
    run(async () => {
      const units = toBaseUnits(amt);
      if (!units) throw new Error("The amount to send must be above zero, with at most 6 decimals.");
      if (!s.noteKey) throw new Error("Create your note key first.");
      setTxs([]);
      const out = await s.transferOps.splitNote({
        signer: s.signer!,
        config: s.chain,
        note,
        sendAmountBaseUnits: units,
        recipientAddress: to,
        recipientNoteKey: recipientKey,
        ownNoteKey: s.noteKey.publicKey,
        onStep: setStep,
      });
      s.replaceNote(note, out.change);
      setHandoff(out.sent);
      setTxs([out.approveTxHash, out.txHash]);
    });

  const withdraw = (note: Note) =>
    run(async () => {
      setTxs([]);
      setHandoff(null);
      const out = await s.transferOps.withdrawNote({ signer: s.signer!, config: s.chain, note, onStep: setStep });
      s.removeNote(note);
      setTxs([out.approveTxHash, out.txHash]);
    });

  const claim = (incoming: IncomingNote) =>
    run(async () => {
      setTxs([]);
      setHandoff(null);
      const out = await s.transferOps.withdrawNote({ signer: s.signer!, config: s.chain, note: incoming.note, onStep: setStep });
      s.removeNote(incoming.note);
      setClaimRows((rows) => rows?.filter((row) => row.note.commitment !== incoming.commitment) ?? null);
      s.setClaimScan((cur) => (cur ? { ...cur, notes: cur.notes.filter((n) => n.commitment !== incoming.commitment) } : cur));
      setTxs([out.approveTxHash, out.txHash]);
    });

  const getTestQusdc = () =>
    run(async () => {
      setTxs([]);
      const out = await s.transferOps.mintTestQusdc({ signer: s.signer!, config: s.chain, amountBaseUnits: "100000000" });
      setTxs([out.txHash]);
    });

  const read = () =>
    run(async () => {
      if (!s.noteKey) throw new Error("Create your note key first.");
      const p = await decryptNote(s.noteKey.privateKey, cipher.trim());
      setReadOut(JSON.stringify(p, null, 2));
    });

  return (
    <section>
      <h1>Confidential transfers</h1>
      <p className="app-note">
        Move value inside a deal without showing the amounts on chain. A transfer splits one note into two, and a proof made in this page
        shows the split is valid. The chain sees the notes and the proof, not the amounts. In this version only the wallet that created the
        deal can move its notes. The deal total is public when it is funded, and the person you send a note to also learns its spend
        secret.
      </p>
      {zkReady === false && (
        <p role="status" className="app-warn">
          The proving files are not on this server, so transfers cannot be made here. Build with the circuit files present.
        </p>
      )}

      <h2>1. Your note key</h2>
      {s.noteKey ? (
        <p>
          Share this key so others can send you notes: <Copyable value={s.noteKey.publicKey} label="note key" full />
        </p>
      ) : (
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !s.signer} onClick={makeKey}>
            Create note key
          </button>
          <span className="app-note">Your wallet signs one message. Nothing is sent to the chain.</span>
        </div>
      )}

      <h2>Notes for you</h2>
      {!s.address ? (
        <p className="app-empty">Connect your wallet to see notes sent to you.</p>
      ) : !s.noteKey ? (
        <p className="app-empty">Create your note key to see notes sent to you.</p>
      ) : (
        <>
          {scanning && <p className="app-status">Checking the chain for notes…</p>}
          {claimRows && <ClaimList rows={claimRows} busy={busy} onClaim={claim} />}
          {s.claimScan?.chainId === s.chain.chainId && s.claimScan.failedRanges.length > 0 && (
            <p role="status" className="app-warn">
              Some blocks could not be read. Refresh to try again.
            </p>
          )}
          {claimError && (
            <p role="alert" className="app-error">
              {claimError}
            </p>
          )}
          <div className="app-row">
            <button type="button" className="btn btn-outline" disabled={busy || scanning} onClick={() => void scanForClaims()}>
              Refresh
            </button>
          </div>
        </>
      )}

      <h2>2. Create a confidential deal</h2>
      {s.chain.chainId === 1983 && (
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !s.signer} onClick={getTestQusdc}>
            Get 100 test QUSDC
          </button>
          <span className="app-note">Free mock tokens for testing. You also need a little testnet QIE for gas.</span>
        </div>
      )}
      <div className="app-form">
        <label>
          Amount (QUSDC)
          <input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Expires in (days)
          <input value={days} inputMode="decimal" onChange={(e) => setDays(e.target.value)} />
        </label>
        <div className="app-row">
          <button type="button" className="btn btn-dark" disabled={busy} onClick={create}>
            Fund the deal
          </button>
        </div>
      </div>

      <h2>3. Your notes</h2>
      {legacyDeals.length > 0 && (
        <p role="status" className="app-warn">
          Deals made before this change cannot be recovered after a reload. Their balance returns through the refund after the deal expires.
        </p>
      )}
      {s.notes.length === 0 ? (
        <p className="app-empty">No notes yet. Funding a deal creates one. Notes live in this page only, so copy any you need to keep.</p>
      ) : (
        <ul className="app-actions" aria-label="Your notes">
          {s.notes.map((n) => (
            <NoteCard key={n.salt} note={n} busy={busy} onSplit={split} onWithdraw={withdraw} />
          ))}
        </ul>
      )}

      {step && <p className="app-status">{STEP_TEXT[step]}</p>}
      {error && (
        <p role="alert" className="app-error">
          {error}
        </p>
      )}
      {txs.length > 0 && (
        <div className="app-done">
          {txs.map((t) => (
            <p key={t} className="app-status">
              Tx <Copyable value={t} label="transaction" kind="tx" />
            </p>
          ))}
        </div>
      )}
      {handoff && (
        <div className="app-action">
          <p>Give this note to the recipient. It holds the spend secret, so send it privately.</p>
          <pre data-testid="handoff-note">{JSON.stringify(handoff, null, 2)}</pre>
          <Copyable value={JSON.stringify(handoff)} label="note" full={false} />
        </div>
      )}

      <h2>Read a note sent to you</h2>
      <div className="app-form">
        <label>
          Encrypted note
          <input value={cipher} onChange={(e) => setCipher(e.target.value)} autoComplete="off" placeholder="0x…" />
        </label>
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={!cipher.trim()} onClick={read}>
            Read note
          </button>
        </div>
        {readOut && <pre data-testid="read-note">{readOut}</pre>}
      </div>
    </section>
  );
}
