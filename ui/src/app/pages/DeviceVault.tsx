import { useState } from "react";
import { useSession } from "../session";

/** Where the note key and notes live on this device, with a backup and a way to erase them. */
export function DeviceVault() {
  const s = useSession();
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);

  async function run(job: () => Promise<string>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setMessage(await job());
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  const exportFile = () =>
    run(async () => {
      const text = await s.exportBackup(password);
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "charta-backup-" + s.address.slice(2, 8).toLowerCase() + ".json";
      a.click();
      URL.revokeObjectURL(url);
      return "Backup saved. Keep the file and the password apart.";
    });

  const importFile = () =>
    run(async () => {
      if (!file) throw new Error("Choose a backup file first.");
      await s.importBackup(await file.text(), password);
      return "Backup restored.";
    });

  return (
    <div className="app-panel device-vault" aria-label="Device storage">
      <div className="panel-head">
        <h2>On this device</h2>
        <span className={"pill " + (s.persisted ? "pill-ok" : "pill-warn")}>{s.persisted ? "Stored, encrypted" : "Not stored"}</span>
      </div>
      <p className="app-note">
        {s.persisted
          ? "Your note key and notes are kept in this browser, encrypted, so a reload does not ask you to sign again. Nothing leaves this device. Funds are never at risk from losing this data: the key can be derived again from your wallet."
          : "This browser cannot store data, so your note key is asked for again after every reload."}
      </p>
      {s.legacyNoteKeys.length > 0 && <p className="app-note">Older notes made with your first note key are still found and can be withdrawn.</p>}
      <div className="app-form">
        <label>
          Backup password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="At least 8 characters" />
        </label>
        <div className="app-row">
          <button type="button" className="btn btn-outline" disabled={busy || !s.noteKey || password.length < 8} onClick={exportFile}>
            Export backup
          </button>
          <label className="file-pick">
            <input type="file" accept="application/json,.json" aria-label="Backup file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          <button type="button" className="btn btn-outline" disabled={busy || !file || password.length < 8} onClick={importFile}>
            Import backup
          </button>
        </div>
      </div>
      {message && <p className="app-status" role="status">{message}</p>}
      {error && <p role="alert" className="app-error">{error}</p>}
      <div className="app-row">
        {confirmForget ? (
          <>
            <span className="app-warn">Erase the stored key and notes on this device? Your funds are not touched.</span>
            <button type="button" className="btn btn-dark" disabled={busy} onClick={() => void run(async () => { await s.forgetDevice(); setConfirmForget(false); return "This device has been cleared."; })}>
              Erase now
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setConfirmForget(false)}>Cancel</button>
          </>
        ) : (
          <button type="button" className="app-link-btn" onClick={() => setConfirmForget(true)}>Forget this device</button>
        )}
      </div>
    </div>
  );
}
