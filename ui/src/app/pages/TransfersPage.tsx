import { Navigate, NavLink } from "react-router-dom";
import { Copyable } from "../Copyable";
import { ProofCard } from "../ProofCard";
import { TransfersProvider, useTransfers } from "./transfers/TransfersContext";
import { STEP_TEXT } from "./transfers/shared";
import { KeyPanel } from "./transfers/KeyPanel";
import { InboxPanel } from "./transfers/InboxPanel";
import { FundPanel } from "./transfers/FundPanel";
import { SendPanel } from "./transfers/SendPanel";

function TransfersView() {
  const { s, tab, zkReady, goSend, notesForYou, step, error, txs } = useTransfers();
  const show = (t: string) => tab === "all" || tab === t;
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
      {show("key") && <KeyPanel />}
      {show("inbox") && <InboxPanel />}
      {show("fund") && <FundPanel />}
      {show("send") && <SendPanel />}
    </section>
  );
}

export function TransfersPage() {
  return (
    <TransfersProvider>
      <TransfersView />
    </TransfersProvider>
  );
}
