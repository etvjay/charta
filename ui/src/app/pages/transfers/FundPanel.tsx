import { useTransfers } from "./TransfersContext";

export function FundPanel() {
  const { s, busy, getTestQusdc, amount, setAmount, days, setDays, create } = useTransfers();
  return (
    <>
<div className="app-panel">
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

      </div>
    </>
  );
}
