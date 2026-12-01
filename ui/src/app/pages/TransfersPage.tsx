import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, NavLink, useParams } from "react-router-dom";
import { Copyable } from "../Copyable";
import { formatQusdc } from "../format";
import { useSession } from "../session";
import { toBaseUnits } from "../dealForm";
import { NOT_A_CARD, formatCard, parseCard } from "../../transfers/card";
import { decryptNote, noteCommitment, type Note } from "../../transfers/notes";
import { zkFilesAvailable } from "../../transfers/prove";
import { refreshClaims, splitOwnNotes, type ClaimRow, type ClaimScan } from "../../transfers/claims";
import { assertStableSigning } from "../../transfers/noteKey";
import { parseNoteKey, type PublishedKeyCheck } from "../../transfers/registry";
import { creatorDealsWithoutSecrets, recoverCreatorNotes } from "../../transfers/recovery";
import { MAX_LIVE_RECIPIENTS, SEND_REASONS, checkSend, liveRecipientsWithRevoke, recordSend, sendRecords, type LiveRecipient } from "../../transfers/recipients";
import type { IncomingNote } from "../../transfers/incoming";
import type { Step } from "../../transfers/chain";
import { ClaimList } from "./ClaimList";
import { ProofCard } from "../ProofCard";
import { DeviceVault } from "./DeviceVault";

const STEP_TEXT: Record<Step, string> = {
  approve: "Approve QUSDC in your wallet",
  create: "Fund the deal in your wallet",
  mandate: "Grant the right to move the note, in your wallet",
  encrypt: "Encrypting the new notes",
  "approve-transfer": "Approve this transfer in your wallet",
  prove: "Making the proof in this page. This takes about half a minute.",
  send: "Send the transfer in your wallet",
  publish: "Publish your note key in your wallet",
};

/** A recipient card, once it has been read. */
interface Card {
  wallet: string;
  publicKey: string;
}

/** The card in the field, or the reason it is not one. An empty field has neither. */
function readCardField(text: string): { card: Card | null; error: string } {
  if (!text.trim()) return { card: null, error: "" };
  try {
    return { card: parseCard(text), error: "" };
  } catch (err) {
    return { card: null, error: err instanceof Error ? err.message : NOT_A_CARD };
  }
}

/** The MandateGranted events for one deal, from the last scan on this chain. */
function grantsOf(scan: ClaimScan | null, chainId: number, dealId: string): Array<{ actor: string }> {
  if (!scan || scan.chainId !== chainId) return [];
  return scan.grants.filter((g) => g.dealId.toLowerCase() === dealId.toLowerCase());
}

/** The note key in the field, or the reason it is not one. An empty field has neither. */
function readKeyField(text: string): { key: string | null; error: string } {
  if (!text.trim()) return { key: null, error: "" };
  try {
    return { key: parseNoteKey(text), error: "" };
  } catch (err) {
    return { key: null, error: err instanceof Error ? err.message : "Paste the 33-byte note key, starting 0x02 or 0x03." };
  }
}

/** A note key typed into the field, with the wallet the chain published for it. `wallet` is null when none has. */
interface KeyLookup {
  key: string;
  wallet: string | null;
  error: string;
}

const NOT_PUBLISHED = "No wallet is published for this key. Ask the recipient to publish their key first.";
/** Shown where the registry could not be read. Claims wait for a read that works, and Refresh tries again. */
const REGISTRY_UNREADABLE = "Could not read the note key registry. Try again.";
const KEY_DIFFERS = "Your published note key differs from the key this wallet derives now. Claims are blocked for notes sent to the published key.";
const NO_KEY_PUBLISHED = "No note key is published for this wallet yet. Publish it so senders can find you.";
const REPUBLISH_WARNING =
  "This wallet already publishes a different note key. Notes sent to the old key stay unreadable after you publish the new one.";

function NoteCard({
  note,
  registry,
  onSend,
  onLookup,
  onWithdraw,
  busy,
}: {
  note: Note;
  /** Where the registry is on, the field takes a note key and the wallet comes from the chain. Elsewhere it takes a card. */
  registry: boolean;
  onSend: (note: Note, amount: string, card: Card) => void;
  onLookup: (publicKey: string) => Promise<string | null>;
  onWithdraw: (note: Note) => void;
  busy: boolean;
}) {
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const [lookup, setLookup] = useState<KeyLookup | null>(null);
  const cardField = useMemo(() => readCardField(text), [text]);
  const keyField = useMemo(() => readKeyField(text), [text]);
  const key = registry ? keyField.key : null;

  // Looks up the wallet once a complete key is in the field. A result for a key that has since changed is dropped.
  // The effect is keyed on the key alone: onLookup changes on every render. The card remounts when the chain changes
  // (see the list key), so a lookup never outlives its chain.
  useEffect(() => {
    if (!key) return;
    let live = true;
    onLookup(key).then(
      (wallet) => live && setLookup({ key, wallet, error: "" }),
      () => live && setLookup({ key, wallet: null, error: REGISTRY_UNREADABLE })
    );
    return () => {
      live = false;
    };
  }, [key]);

  const found = key && lookup?.key === key ? lookup : null;
  const recipient: Card | null = registry ? (found?.wallet ? { wallet: found.wallet, publicKey: found.key } : null) : cardField.card;
  const fieldError = registry ? keyField.error : cardField.error;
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
        {registry ? "Recipient note key" : "Recipient card"}
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={registry ? "0x02… or 0x03…" : "charta-card-v1:0x…:0x…"}
        />
      </label>
      {fieldError && (
        <p role="alert" className="app-error">
          {fieldError}
        </p>
      )}
      {key && !found && <p className="app-status">Looking up the wallet for this key…</p>}
      {found?.error && (
        <p role="alert" className="app-error">
          {found.error}
        </p>
      )}
      {found && !found.error && !found.wallet && (
        <p role="alert" className="app-error">
          {NOT_PUBLISHED}
        </p>
      )}
      {recipient && (
        <div className="app-row">
          <p className="app-note">
            {registry ? (
              <>
                Send to <Copyable value={recipient.wallet} label="recipient wallet" full />, the wallet published for this key.
              </>
            ) : (
              <>
                Send to <Copyable value={recipient.wallet} label="recipient wallet" full />, from the card. The chain has not checked this wallet.
              </>
            )}
          </p>
          <button type="button" className="btn btn-dark" disabled={busy} onClick={() => onSend(note, amount, recipient)}>
            Confirm and send
          </button>
        </div>
      )}
      <p className="app-note">
        Or pay the whole note out as tokens to <Copyable value={note.stealthAddress} label="note address" />. The amount and the address become
        public. The wallet that created the deal needs a mandate for at least this amount.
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
  const [zkReady, setZkReady] = useState<boolean | null>(null);
  const [cipher, setCipher] = useState("");
  const [readOut, setReadOut] = useState("");
  const [claimRows, setClaimRows] = useState<ClaimRow[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [claimError, setClaimError] = useState("");
  const [recipientView, setRecipientView] = useState<{ dealId: string; legIndex: number; rows: LiveRecipient[] } | null>(null);
  const [published, setPublished] = useState<string | null>(null);
  /** The registry check for the wallet, note key and chain it was made for. */
  const [keyCheck, setKeyCheck] = useState<{ key: string; check: PublishedKeyCheck | { state: "unknown" } } | null>(null);
  /** Set when the wallet asks to publish over a different published key. That publish waits for a confirm. */
  const [confirmRepublish, setConfirmRepublish] = useState(false);
  const [checkRound, setCheckRound] = useState(0);
  const busy = step !== null;
  const registry = Boolean(s.chain.noteKeyRegistry);
  /** The wallet the chain published for a note key. A failed read rejects, so the field can say so. */
  const lookupWallet = async (publicKey: string) => s.transferOps.walletForKey({ config: s.chain, publicKey });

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
        noteKeyPrivateKey: s.noteKeyRing,
        nowSeconds: Math.floor(s.now() / 1000),
        scan: s.claimScan,
      });
      if (liveScanKey.current !== key) return;
      s.setClaimScan(out.scan);
      // The creator's own change notes go to Your notes, so they can be sent or withdrawn after a reload. Others stay claims.
      const split = splitOwnNotes(out.rows, out.scan.funded, s.address);
      setClaimRows(split.forYou);
      // Rebuilds the creator's first notes from the key. A note already in the list is not added twice.
      const recovered = await recoverCreatorNotes({ creator: s.address, noteKeyPrivateKey: s.noteKeyRing, funded: out.scan.funded, vault: reader, alreadyActive: split.own.map((n) => n.commitment) });
      if (liveScanKey.current === key) s.addNotes([...recovered, ...split.own.map((n) => n.note)]);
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

  // Checks the published note key on connect, after the key is derived, after a publish, and on Refresh.
  useEffect(() => {
    if (!s.address || !s.noteKey || !s.chain.noteKeyRegistry) return;
    const key = scanKey;
    let live = true;
    s.claimReader()
      .publishedKeyCheck(s.address, s.noteKey.publicKey)
      .then(
        (check) => live && setKeyCheck({ key, check }),
        () => live && setKeyCheck({ key, check: { state: "unknown" } })
      );
    return () => {
      live = false;
    };
  }, [scanKey, published, checkRound]);

  /** Deals made before the change. Their first note cannot be rebuilt from the key, so the page says so. */
  const legacyDeals = useMemo(
    () =>
      s.address && s.noteKey && s.claimScan !== null && s.claimScan.chainId === s.chain.chainId
        ? creatorDealsWithoutSecrets({ creator: s.address, noteKeyPrivateKey: s.noteKeyRing, funded: s.claimScan.funded })
        : [],
    [s.address, s.noteKey, s.noteKeyRing, s.claimScan, s.chain.chainId]
  );

  /** This wallet's own notes, by commitment. The scan finds them too, so Notes for you leaves them out. */
  const ownCommitments = useMemo(() => new Set(s.notes.map((n) => noteCommitment(n))), [s.notes]);
  const notesForYou = claimRows?.filter((row) => !ownCommitments.has(row.note.commitment)) ?? null;
  /** Why claims are held for this wallet, or null when they may be offered. A check still running holds them too. */
  const keyNow = keyCheck?.key === scanKey ? keyCheck.check : null;
  const claimsHeld = !registry
    ? null
    : keyNow === null
      ? "Checking the published note key…"
      : keyNow.state === "different"
        ? KEY_DIFFERS
        : keyNow.state === "unknown"
          ? REGISTRY_UNREADABLE
          : null;

  /** Re-reads the notes and checks the published key again, so a registry read that failed can be retried. */
  const refresh = () => {
    setCheckRound((n) => n + 1);
    void scanForClaims();
  };

  /** The live recipients on a deal, each with whether Revoke is offered for it. */
  async function loadRecipients(creator: string, dealId: string, legIndex: number, grants: Array<{ actor: string }>): Promise<LiveRecipient[]> {
    const reader = s.claimReader();
    return liveRecipientsWithRevoke({
      dealId,
      creator,
      grants,
      mandateOf: (actor) => reader.getMandate(dealId, actor),
      isCommitmentActive: (id, commitment) => reader.isCommitmentActive(id, commitment),
      nowSeconds: Math.floor(s.now() / 1000),
      legIndex,
    });
  }

  const makeKey = () => run(async () => s.createNoteKey());

  /** After funding, the new note is on the Send tab. */
  const [goSend, setGoSend] = useState(false);
  const create = () =>
    run(async () => {
      const units = toBaseUnits(amount);
      const d = Number(days);
      if (!units) throw new Error("The amount must be above zero, with at most 6 decimals.");
      if (!Number.isFinite(d) || d <= 0) throw new Error("Expiry must be a number of days above zero.");
      if (!s.noteKey) throw new Error("Create your note key first.");
      setTxs([]);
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
      setGoSend(true);
    });

  /**
   * Sends part of a note to a recipient, by card or by note key. The chain is read first, so the recipient count includes grants made since
   * the last scan. The mandate is granted before the split, so the recipient can claim the note the split makes.
   */
  const sendTo = (note: Note, amt: string, card: Card) =>
    run(async () => {
      const units = toBaseUnits(amt);
      if (!units) throw new Error("The amount to send must be above zero, with at most 6 decimals.");
      const creator = s.address;
      const signer = s.signer;
      const noteKey = s.noteKey;
      if (!creator || !signer) throw new Error("Connect your wallet first.");
      if (!noteKey) throw new Error("Create your note key first.");
      if (scanning) throw new Error("Wait for the chain check to finish, then send.");
      setTxs([]);
      const reader = s.claimReader();
      const nowSeconds = Math.floor(s.now() / 1000);
      const fresh = await refreshClaims({ reader, chain: s.chain, wallet: creator, noteKeyPrivateKey: s.noteKeyRing, nowSeconds, scan: s.claimScan });
      s.setClaimScan(fresh.scan);
      // A range that could not be read may hold a grant that counts toward the limit. Without the count, the send waits.
      if (fresh.scan.failedRanges.length > 0) {
        throw new Error("Some blocks could not be read, so the recipient count cannot be checked. Refresh to try again.");
      }
      const grants = grantsOf(fresh.scan, s.chain.chainId, note.dealId);
      const deal = await reader.getDeal(note.dealId);
      const mandateOf = (actor: string) => reader.getMandate(note.dealId, actor);
      const check = await checkSend({ creator, dealId: note.dealId, wallet: card.wallet, deal, grants, mandateOf, nowSeconds, legIndex: note.legIndex });
      if (!check.ok) {
        if (check.reason === SEND_REASONS.limit) {
          setRecipientView({ dealId: note.dealId, legIndex: note.legIndex, rows: await loadRecipients(creator, note.dealId, note.legIndex, grants) });
        }
        throw new Error(check.reason);
      }
      setStep("mandate");
      const mandate = await mandateOf(card.wallet);
      await s.transferOps.grantRecipientMandate({
        signer,
        config: s.chain,
        dealId: note.dealId,
        legIndex: note.legIndex,
        wallet: card.wallet,
        deal,
        mandate,
        expiresAt: deal.expiresAt,
      });
      const out = await s.transferOps.splitNote({
        signer,
        config: s.chain,
        note,
        sendAmountBaseUnits: units,
        recipientAddress: card.wallet,
        recipientNoteKey: card.publicKey,
        ownNoteKey: noteKey.publicKey,
        onStep: setStep,
      });
      s.replaceNote(note, out.change);
      recordSend(note.dealId, card.wallet, noteCommitment(out.sent));
      setTxs([out.approveTxHash, out.txHash]);
    });

  /** Ends one recipient's right to claim on this deal, then shows who is still live. */
  const revokeRecipient = (dealId: string, legIndex: number, wallet: string) =>
    run(async () => {
      const creator = s.address;
      const signer = s.signer;
      if (!creator || !signer) throw new Error("Connect your wallet first.");
      setTxs([]);
      const out = await s.transferOps.revokeRecipientMandate({ signer, config: s.chain, dealId, wallet });
      setTxs([out.txHash]);
      const rows = await loadRecipients(creator, dealId, legIndex, grantsOf(s.claimScan, s.chain.chainId, dealId));
      setRecipientView({ dealId, legIndex, rows });
    });

  /** Publishes this wallet's note key, so a sender can find the wallet from the key alone. */
  const publish = () =>
    run(async () => {
      const wallet = s.address;
      const signer = s.signer;
      const noteKey = s.noteKey;
      if (!wallet || !signer) throw new Error("Connect your wallet first.");
      if (!noteKey) throw new Error("Create your note key first.");
      setTxs([]);
      setStep("publish");
      await assertStableSigning(signer);
      const out = await s.transferOps.publishNoteKey({ signer, config: s.chain, noteKey, wallet });
      setTxs([out.txHash]);
      setPublished(`${s.chain.chainId}|${wallet}|${noteKey.publicKey}`);
    });

  const withdraw = (note: Note) =>
    run(async () => {
      setTxs([]);
      const out = await s.transferOps.withdrawNote({ signer: s.signer!, config: s.chain, note, onStep: setStep });
      s.removeNote(note);
      setTxs([out.approveTxHash, out.txHash]);
    });

  const claim = (incoming: IncomingNote) =>
    run(async () => {
      setTxs([]);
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
      let last: unknown = new Error("Could not read this note.");
      for (const k of s.noteKeyRing) {
        try {
          setReadOut(JSON.stringify(await decryptNote(k, cipher.trim()), null, 2));
          return;
        } catch (err) {
          last = err;
        }
      }
      throw last;
    });

  /** The chain, wallet and note key this page last published. A changed wallet or key shows no status. */
  const publishKey = s.address && s.noteKey ? `${s.chain.chainId}|${s.address}|${s.noteKey.publicKey}` : "";
  /** Publishing waits for a registry read that finished. Publishing over a key the page has not read could overwrite it unseen. */
  const publishReady = keyNow !== null && keyNow.state !== "unknown";
  const publishNote = !s.chain.noteKeyRegistry
    ? "Publishing is not available on this network yet. Senders use your card."
    : published === publishKey
      ? "Published. Senders can now find this wallet with your note key."
      : keyNow === null
        ? "Publishing opens once the published key is checked."
        : keyNow.state === "unknown"
          ? "Publishing waits until the published key can be read. Refresh to try again."
          : keyNow.state === "none"
            ? NO_KEY_PUBLISHED
            : "After this, senders can find this wallet from your note key alone.";

  const { tab = "all" } = useParams();
  const show = (t: string) => tab === "all" || tab === t;
  useEffect(() => {
    if (tab === "send") setGoSend(false);
  }, [tab]);

  return (
    <section>
      <h1>Confidential transfers</h1>
      {tab !== "all" && tab !== "key" && (
        <p className="app-note">
          {tab === "inbox" && "Notes other wallets sent to you. Claim one to move it into your wallet as QUSDC."}
          {tab === "fund" && "Fund a deal once in QUSDC. It becomes a note that only you can split and send."}
          {tab === "send" && "Split a note and send part of it to another wallet. The amounts stay off the chain."}
        </p>
      )}
      {(tab === "all" || tab === "key") && (
      <p className="app-note">
        Move value inside a deal without showing the amounts on chain. A transfer splits one note into two, and a proof made in this page
        shows the split is valid. The chain sees the notes and the proof, not the amounts. Only the wallet that created a deal can send from
        it in this version. A recipient claims notes sent to their wallet. The deal total is public when it is funded, and the person you
        send a note to also learns its spend secret.
      </p>
      )}
      {zkReady === false && (
        <p role="status" className="app-warn">
          The proving files are not on this server, so transfers cannot be made here. Build with the circuit files present.
        </p>
      )}

      {goSend && tab !== "all" && tab !== "send" && <Navigate to="/app/transfers/send" replace />}
      {tab !== "all" && (
        <nav aria-label="Transfer steps" className="app-tabs">
          <NavLink to="/app/transfers/key">1 Note key</NavLink>
          <NavLink to="/app/transfers/inbox">Inbox{notesForYou && notesForYou.length > 0 ? <span className="app-count">{notesForYou.length}</span> : null}</NavLink>
          <NavLink to="/app/transfers/fund">2 Fund</NavLink>
          <NavLink to="/app/transfers/send">3 Send{s.notes.length > 0 ? <span className="app-count">{s.notes.length}</span> : null}</NavLink>
        </nav>
      )}
      {step && <ProofCard step={step} label={STEP_TEXT[step]} />}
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

      {show("key") && (<div className="app-panel">
      <div className="panel-head">
        <h2>{registry ? "1. Your note key" : "1. Your card"}</h2>
        <span className={"pill " + (s.noteKey ? "pill-ok" : "pill-muted")}>{s.noteKey ? "Created" : "Not created"}</span>
      </div>
      {!s.noteKey ? (
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !s.signer} onClick={makeKey}>
            Create note key
          </button>
          <span className="app-note">Your wallet signs one message. Nothing is sent to the chain.</span>
        </div>
      ) : s.address && registry ? (
        <p>
          Your wallet is <Copyable value={s.address} label="wallet" full /> and your note key is{" "}
          <Copyable value={s.noteKey.publicKey} label="note key" full />. Share this note key. Publish it below first, so senders can find
          your wallet from it.
        </p>
      ) : s.address ? (
        <p>
          Share this card so others can send you notes. It holds your wallet and your note key:{" "}
          <Copyable value={formatCard(s.address, s.noteKey.publicKey)} label="card" full />
        </p>
      ) : (
        <p className="app-empty">{registry ? "Connect your wallet to show your note key." : "Connect your wallet to make your card."}</p>
      )}
      {s.address && s.noteKey && (
        <div className="app-row">
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy || !s.signer || !s.chain.noteKeyRegistry || !publishReady}
            onClick={keyNow?.state === "different" ? () => setConfirmRepublish(true) : publish}
          >
            Publish note key
          </button>
          <span className="app-note">{publishNote}</span>
        </div>
      )}
      {s.address && s.noteKey && confirmRepublish && keyNow?.state === "different" && (
        <div className="app-row">
          <span role="status" className="app-warn">
            {REPUBLISH_WARNING}
          </span>
          <button
            type="button"
            className="btn btn-dark"
            disabled={busy || !s.signer}
            onClick={() => {
              setConfirmRepublish(false);
              publish();
            }}
          >
            Publish new key
          </button>
          <button type="button" className="btn btn-outline" onClick={() => setConfirmRepublish(false)}>
            Keep current key
          </button>
        </div>
      )}

      </div>)}
      {show("key") && s.noteKey && <DeviceVault />}

      {show("inbox") && (<div className="app-panel">
      <div className="panel-head">
        <h2>Notes for you</h2>
        {notesForYou && <span className="pill">{notesForYou.length} waiting</span>}
      </div>
      {!s.address ? (
        <p className="app-empty">Connect your wallet to see notes sent to you.</p>
      ) : !s.noteKey ? (
        <p className="app-empty">Create your note key to see notes sent to you.</p>
      ) : (
        <>
          {scanning && <p className="app-status">Checking the chain for notes…</p>}
          {notesForYou && <ClaimList rows={notesForYou} busy={busy} held={claimsHeld} onClaim={claim} />}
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
            <button type="button" className="btn btn-outline" disabled={busy || scanning} onClick={refresh}>
              Refresh
            </button>
          </div>
        </>
      )}

      <details className="app-legacy">
        <summary>
          <h2>Import a note sent before this change</h2>
        </summary>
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
      </details>
      </div>)}

      {show("fund") && (<div className="app-panel">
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

      </div>)}

      {show("send") && (<div className="app-panel">
      <div className="panel-head">
        <h2>3. Your notes</h2>
        <span className="pill">{s.notes.length} held</span>
      </div>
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
            <NoteCard key={`${s.chain.chainId}:${n.salt}`} note={n} registry={registry} busy={busy} onLookup={lookupWallet} onSend={sendTo} onWithdraw={withdraw} />
          ))}
        </ul>
      )}
      {recipientView && (
        <section className="app-action" aria-label="Recipients on this deal">
          <p>
            {recipientView.rows.length} of {MAX_LIVE_RECIPIENTS} recipients on this deal have a live right to claim. Revoke one to free a slot.
          </p>
          <ul>
            {recipientView.rows.map((row) => (
              <li key={row.wallet}>
                <Copyable value={row.wallet} label="recipient wallet" kind="address" />{" "}
                {row.revocable ? (
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={busy}
                    onClick={() => void revokeRecipient(recipientView.dealId, recipientView.legIndex, row.wallet)}
                  >
                    Revoke
                  </button>
                ) : (
                  <span className="app-note">
                    {sendRecords(recipientView.dealId, row.wallet).length > 0
                      ? "Has a note not claimed yet."
                      : "Not sent from this page, so its notes cannot be checked here."}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      </div>)}
    </section>
  );
}
