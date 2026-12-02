import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { useSession } from "../../session";
import { toBaseUnits } from "../../dealForm";
import { decryptNote, noteCommitment, type Note } from "../../../transfers/notes";
import { zkFilesAvailable } from "../../../transfers/prove";
import { refreshClaims, splitOwnNotes, type ClaimRow } from "../../../transfers/claims";
import { assertStableSigning } from "../../../transfers/noteKey";
import { type PublishedKeyCheck } from "../../../transfers/registry";
import { creatorDealsWithoutSecrets, recoverCreatorNotes } from "../../../transfers/recovery";
import { SEND_REASONS, checkSend, liveRecipientsWithRevoke, recordSend, type LiveRecipient } from "../../../transfers/recipients";
import type { IncomingNote } from "../../../transfers/incoming";
import type { Step } from "../../../transfers/chain";
import { type Card, KEY_DIFFERS, NO_KEY_PUBLISHED, REGISTRY_UNREADABLE, grantsOf } from "./shared";
import "./transfers.css";

function useTransfersState() {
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
  const lookupKey = async (wallet: string) => s.transferOps.noteKeyFor({ config: s.chain, wallet });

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
            : "After this, senders can send to this wallet address alone.";
  const { tab = "all" } = useParams();
  useEffect(() => {
    if (tab === "send") setGoSend(false);
  }, [tab]);

  return {
    s, amount, setAmount, days, setDays, step, error, txs, zkReady, cipher, setCipher, readOut, scanning, claimError, recipientView,
    published, confirmRepublish, setConfirmRepublish, busy, registry, lookupWallet, lookupKey, goSend, legacyDeals, notesForYou, keyNow, claimsHeld,
    refresh, makeKey, create, sendTo, revokeRecipient, publish, withdraw, claim, getTestQusdc, read, publishReady, publishNote, tab,
  };
}

export type Transfers = ReturnType<typeof useTransfersState>;
const TransfersContext = createContext<Transfers | null>(null);

export function TransfersProvider({ children }: { children: ReactNode }) {
  return <TransfersContext.Provider value={useTransfersState()}>{children}</TransfersContext.Provider>;
}

export function useTransfers(): Transfers {
  const v = useContext(TransfersContext);
  if (!v) throw new Error("useTransfers needs a TransfersProvider");
  return v;
}
