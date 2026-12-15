import { useState } from "react";
import { supabase } from "../lib/supabase";

type Preview = { email: string; owned: { id: string; name: string; leads: number; members: number }[]; member_of: string[] };

/** Permanent account deletion (Google Play requirement). */
export default function DeleteAccountCard() {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start() {
    setOpen(true); setError(""); setTyped(""); setPreview(null);
    const { data, error } = await supabase.functions.invoke("delete-account", { body: { action: "preview" } });
    if (error) setError("Could not load your account details. Try again."); else setPreview(data as Preview);
  }

  async function confirm() {
    setBusy(true); setError("");
    const { data, error } = await supabase.functions.invoke("delete-account", { body: { action: "delete", confirm: "DELETE" } });
    if (error || !(data as any)?.ok) { setBusy(false); setError((data as any)?.error ?? "Could not delete the account. Please WhatsApp Leadnest support."); return; }
    await supabase.auth.signOut();
    location.href = "/";
  }

  return (
    <section className="card danger-zone">
      <h3>Delete my account</h3>
      <p className="muted small">Permanently delete your login and every workspace you own, with all its leads. This cannot be undone.</p>
      <button className="btn danger-outline" onClick={start}>Delete my account…</button>

      {open && (
        <div className="modal-backdrop" onClick={() => !busy && setOpen(false)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Delete your account?</h3>
            {!preview && !error && <div className="spinner" />}
            {preview && (
              <>
                <p className="small">This permanently deletes <b>{preview.email || "your account"}</b> and:</p>
                <ul className="small del-list">
                  {preview.owned.map((w) => (
                    <li key={w.id}><b>{w.name}</b>: {w.leads.toLocaleString("en-IN")} lead{w.leads === 1 ? "" : "s"}{w.members > 1 ? `, and ${w.members - 1} teammate${w.members === 2 ? "" : "s"} will lose access` : ""}</li>
                  ))}
                  {preview.member_of.length > 0 && <li>You'll leave {preview.member_of.join(", ")} (their leads stay with them).</li>}
                  <li>Any active subscription is cancelled.</li>
                </ul>
                <p className="muted small">Need your leads? Close this and use Leads → Export first.</p>
                <label className="small">Type <b>DELETE</b> to confirm
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" placeholder="DELETE" />
                </label>
              </>
            )}
            {error && <div className="notice error small">{error}</div>}
            <div className="row gap end">
              <button className="btn ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn danger" disabled={!preview || typed !== "DELETE" || busy} onClick={confirm}>{busy ? "Deleting…" : "Delete permanently"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
