import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import { prettyPhone, tenDigits } from "../lib/phone";

async function call<T = any>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("wa-alert-number", { body });
  if (error) {
    let msg = error.message;
    try { const j = await (error as any).context?.json(); if (j?.error) msg = j.error; } catch { /* keep message */ }
    throw new Error(msg);
  }
  return data as T;
}

export interface AlertProfile { phone: string | null; wa_alert_phone: string | null; whatsapp_new_leads: boolean }

export async function loadAlertProfile(uid: string): Promise<AlertProfile> {
  const { data } = await supabase.from("profiles").select("phone, wa_alert_phone, whatsapp_new_leads").eq("id", uid).maybeSingle();
  return (data as AlertProfile) ?? { phone: null, wa_alert_phone: null, whatsapp_new_leads: false };
}

/** Number + "I agree" + Save. Launch mode: the number is saved as typed (no code). */
export function WhatsAppNumberForm({ initial, onSaved, onCancel, saveLabel = "Save number" }: {
  initial?: string | null; onSaved: (phone: string) => void; onCancel?: () => void; saveLabel?: string;
}) {
  const [num, setNum] = useState(tenDigits(initial ?? "") ?? "");
  const [agree, setAgree] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ten = tenDigits(num);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ten) return setError("Enter a 10-digit Indian mobile number");
    if (!agree) return setError("Tick \"I agree to get lead alerts on WhatsApp\" to continue.");
    setBusy(true); setError("");
    try {
      const r = await call<{ phone: string }>({ action: "save", phone: ten, consent: true });
      onSaved(r.phone);
    } catch (err) { setError(err instanceof Error ? err.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  return (
    <form className="phone-otp" onSubmit={save}>
      <label>WhatsApp number for lead alerts
        <div className="phone-input">
          <span className="cc">+91</span>
          <input value={num} onChange={(e) => { setNum(e.target.value); setError(""); }} inputMode="numeric" autoComplete="tel-national"
            placeholder="98765 43210" maxLength={14} autoFocus required />
        </div>
      </label>
      {ten && <p className="muted small" style={{ margin: 0 }}>Alerts will go to <b>{prettyPhone("+91" + ten)}</b>. Please check the number is correct.</p>}
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); setError(""); }} />
        <span><b>I agree to get lead alerts on WhatsApp</b><br />
          <span className="muted small">From the Leadnest CRM number. You can turn this off any time in Settings.</span></span>
      </label>
      {error && <div className="notice error small">{error}</div>}
      <button className="btn primary block" disabled={busy || !ten || !agree}>{busy ? "Saving…" : saveLabel}</button>
      {onCancel && <button type="button" className="link small" onClick={onCancel}>Cancel</button>}
    </form>
  );
}

/** Settings card: each person's own WhatsApp number + on/off for new/assigned lead alerts. */
export default function WhatsAppAlertsCard() {
  const { session } = useSession();
  const uid = session!.user.id;
  const [p, setP] = useState<AlertProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function load() { setP(await loadAlertProfile(uid)); }
  useEffect(() => { load(); }, [uid]);

  async function remove() {
    if (!confirm("Remove this WhatsApp number? You'll stop getting lead alerts on WhatsApp.")) return;
    setBusy(true); setError("");
    try { await call({ action: "remove" }); await load(); setDone("WhatsApp number removed."); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  async function toggleConsent() {
    if (!p?.wa_alert_phone) return;
    const next = !p.whatsapp_new_leads;
    setP({ ...p, whatsapp_new_leads: next }); setDone("");
    const { error } = await supabase.from("profiles").update({ whatsapp_new_leads: next }).eq("id", uid);
    if (error) { setP({ ...p }); setError(error.message); }
  }

  if (!p) return null;

  return (
    <section className="card" id="whatsapp-alerts">
      <h3>WhatsApp lead alerts</h3>
      <p className="muted small">Get a WhatsApp message from <b>Leadnest CRM</b> when a new lead arrives or is assigned to you. Each team member adds their own number.</p>
      {done && <div className="notice ok small">{done}</div>}

      {editing ? (
        <WhatsAppNumberForm initial={p.wa_alert_phone} onCancel={() => setEditing(false)}
          onSaved={async (phone) => { await load(); setEditing(false); setDone("Saved. Lead alerts will go to " + prettyPhone(phone) + " on WhatsApp."); }} />
      ) : (
        <>
          <div className="row between wrap gap">
            <span>
              <span className="muted small">WhatsApp number for lead alerts</span><br />
              {p.wa_alert_phone ? <b>{prettyPhone(p.wa_alert_phone)}</b> : <span className="muted">Not added yet</span>}
            </span>
            <div className="row gap">
              <button className="btn small" onClick={() => { setEditing(true); setDone(""); setError(""); }}>{p.wa_alert_phone ? "Change" : "Add number"}</button>
              {p.wa_alert_phone && <button className="link danger small" disabled={busy} onClick={remove}>Remove</button>}
            </div>
          </div>
          {p.wa_alert_phone && (
            <label className="check" style={{ marginTop: 14 }}>
              <input type="checkbox" checked={p.whatsapp_new_leads} onChange={toggleConsent} />
              <span><b>I agree to get lead alerts on WhatsApp</b><br />
                <span className="muted small">{p.whatsapp_new_leads ? "On. Untick any time to stop." : "Off. Tick to start getting alerts again."}</span>
              </span>
            </label>
          )}
          {error && <div className="notice error small">{error}</div>}
        </>
      )}
    </section>
  );
}
