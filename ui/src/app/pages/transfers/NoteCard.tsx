import { useEffect, useMemo, useState } from "react";
import { Copyable } from "../../Copyable";
import { formatQusdc } from "../../format";
import { type Note } from "../../../transfers/notes";
import { type Card, type KeyLookup, NOT_PUBLISHED, NO_NOTE_KEY_FOR_WALLET, REGISTRY_UNREADABLE, readCardField, readKeyField } from "./shared";

export function NoteCard({
  note,
  registry,
  onSend,
  onLookup,
  onLookupKey,
  onWithdraw,
  busy,
}: {
  note: Note;
  /** Where the registry is on, the field takes a note key and the wallet comes from the chain. Elsewhere it takes a card. */
  registry: boolean;
  onSend: (note: Note, amount: string, card: Card) => void;
  onLookup: (publicKey: string) => Promise<string | null>;
  /** The note key a wallet published, or null when it has published none. */
  onLookupKey: (wallet: string) => Promise<string | null>;
  onWithdraw: (note: Note) => void;
  busy: boolean;
}) {
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const [lookup, setLookup] = useState<KeyLookup | null>(null);
  const cardField = useMemo(() => readCardField(text), [text]);
  const keyField = useMemo(() => readKeyField(text), [text]);
  const typedWallet = registry && /^0x[0-9a-fA-F]{40}$/.test(text.trim()) ? text.trim() : null;
  const [byWallet, setByWallet] = useState<{ wallet: string; key: string | null; error: string } | null>(null);
  const key = registry ? keyField.key : null;

  // A wallet address is enough to send to: the registry holds the note key that wallet published.
  useEffect(() => {
    if (!typedWallet) return;
    let live = true;
    onLookupKey(typedWallet).then(
      (k) => live && setByWallet({ wallet: typedWallet, key: k, error: "" }),
      () => live && setByWallet({ wallet: typedWallet, key: null, error: REGISTRY_UNREADABLE })
    );
    return () => {
      live = false;
    };
  }, [typedWallet]);
  const walletFound = typedWallet && byWallet?.wallet === typedWallet ? byWallet : null;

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
  const recipient: Card | null = registry
    ? typedWallet
      ? walletFound?.key
        ? { wallet: typedWallet, publicKey: walletFound.key }
        : null
      : found?.wallet
        ? { wallet: found.wallet, publicKey: found.key }
        : null
    : cardField.card;
  const fieldError = registry ? (typedWallet ? "" : keyField.error) : cardField.error;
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
        {registry ? "Recipient wallet or note key" : "Recipient card"}
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={registry ? "Wallet address 0x…, or note key 0x02…" : "charta-card-v1:0x…:0x…"}
        />
      </label>
      {fieldError && (
        <p role="alert" className="app-error">
          {fieldError}
        </p>
      )}
      {key && !found && <p className="app-status">Looking up the wallet for this key…</p>}
      {typedWallet && !walletFound && <p className="app-status">Looking up the note key this wallet published…</p>}
      {walletFound?.error && (
        <p role="alert" className="app-error">
          {walletFound.error}
        </p>
      )}
      {walletFound && !walletFound.error && !walletFound.key && (
        <p role="alert" className="app-error">
          {NO_NOTE_KEY_FOR_WALLET}
        </p>
      )}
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
                Send to <Copyable value={recipient.wallet} label="recipient wallet" full />, using the note key it published.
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
