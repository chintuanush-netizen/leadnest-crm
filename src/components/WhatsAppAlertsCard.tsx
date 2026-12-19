import { useEffect, useState } from "react";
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

const CRM_NUMBER_PRETTY = "+91 94907 43366";

interface AlertProfile { phone: string | null; wa_alert_phone: string | null; whatsapp_new_leads: boolean }

/** Per-person WhatsApp number (verified by OTP) + consent for new/assigned lead alerts. */
export default function WhatsAppAlertsCard() {
  const { session } = useSession();
  const uid = session!.user.id;
  const [p, setP] = useState<AlertProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const [agree, setAgree] = useState(false);
  const [req, setReq] = useState<{ text: string; link: string; minutes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function load() {
    const { data } = await supabase.from("profiles").select("phone, wa_alert_phone, whatsapp_new_leads").eq("id", uid).maybeSingle();
    setP((data as AlertProfile) ?? { phone: null, wa_alert_phone: null, whatsapp_new_leads: false });
  }
  useEffect(() => { load(); }, [uid]);
  // While a verification is pending, check every 3 seconds whether the WhatsApp message arrived.
  useEffect(() => {
    if (!req) return;
    const startedAt = Date.now();
    const t = setInterval(async () => {
      const { data } = await supabase.from("profiles").select("phone, wa_alert_phone, whatsapp_new_leads, wa_alert_verified_at").eq("id", uid).maybeSingle();
      const v = (data as any)?.wa_alert_verified_at;
      if (v && new Date(v).getTime() >= startedAt - 5000) {
        clearInterval(t);
        await finish("Number verified. You'll get new lead alerts on WhatsApp at " + prettyPhone((data as any).wa_alert_phone));
      } else if (Date.now() - startedAt > req.minutes * 60_000) {
        clearInterval(t);
        setReq(null);
        setError("The code expired. Tap Verify on WhatsApp to try again.");
      }
    }, 3000);
    return () => clearInterval(t);
  }, [req]);

  function startEdit() {
    setEditing(true); setReq(null); setError(""); setDone("");
    setAgree(false);
  }
  function stopEdit() { setEditing(false); setReq(null); setError(""); }

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true); setError("");
    try { return await fn(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  async function startInbound() {
    if (!agree) return setError("Tick \"I agree to get lead alerts on WhatsApp\" to continue.");
    const r = await run(() => call<{ text: string; link: string; minutes: number }>({ action: "start_inbound", consent: true }));
    if (!r) return;
    setReq(r);
    window.open(r.link, "_blank", "noopener");
  }

  async function useLogin() {
    if (!agree) return setError("Tick \"I agree to get lead alerts on WhatsApp\" to continue.");
    const r = await run(() => call<{ phone: string }>({ action: "use_login", consent: true }));
    if (r) await finish("WhatsApp lead alerts are on for " + prettyPhone(r.phone));
  }

  async function remove() {
    if (!confirm("Remove this WhatsApp number? You'll stop getting lead alerts on WhatsApp.")) return;
    const r = await run(() => call({ action: "remove" }));
    if (r) { await load(); setDone("WhatsApp number removed."); }
  }

  async function finish(text: string) { await load(); stopEdit(); setDone(text); }

  async function toggleConsent() {
    if (!p?.wa_alert_phone) return;
    const next = !p.whatsapp_new_leads;
    setP({ ...p, whatsapp_new_leads: next }); setDone("");
    const { error } = await supabase.from("profiles").update({ whatsapp_new_leads: next }).eq("id", uid);
    if (error) { setP({ ...p }); setError(error.message); }
  }

  if (!p) return null;
  const loginTen = tenDigits(p.phone ?? "");

  return (
    <section className="card" id="whatsapp-alerts">
      <h3>WhatsApp lead alerts</h3>
      <p className="muted small">Get a WhatsApp message from <b>Leadnest CRM</b> when a new lead arrives or is assigned to you.</p>
      {done && <div className="notice ok small">{done}</div>}

      {!editing ? (
        <>
          <div className="row between wrap gap">
            <span>
              <span className="muted small">WhatsApp number for lead alerts</span><br />
              {p.wa_alert_phone ? <b>{prettyPhone(p.wa_alert_phone)} <span className="pill green">Verified</span></b> : <span className="muted">Not added yet</span>}
            </span>
            <div className="row gap">
              <button className="btn small" onClick={startEdit}>{p.wa_alert_phone ? "Change" : "Add number"}</button>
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
      ) : !req ? (
        <div className="phone-otp">
          <p className="small">We'll verify the number by you sending us a short message on WhatsApp. Send it from the WhatsApp number where you want the alerts.</p>
          <label className="check">
            <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); setError(""); }} />
            <span><b>I agree to get lead alerts on WhatsApp</b><br />
              <span className="muted small">From the Leadnest CRM number. You can turn this off any time.</span></span>
          </label>
          {error && <div className="notice error small">{error}</div>}
          <button className="btn primary block" disabled={busy || !agree} onClick={startInbound}>{busy ? "Please wait…" : "Verify on WhatsApp"}</button>
          {loginTen && loginTen !== tenDigits(p.wa_alert_phone ?? "") && (
            <button type="button" className="btn ghost block" disabled={busy || !agree} onClick={useLogin}>
              Use my login number {prettyPhone(p.phone)} (already verified)
            </button>
          )}
          <button type="button" className="link small" onClick={stopEdit}>Cancel</button>
        </div>
      ) : (
        <div className="phone-otp">
          <p className="small"><b>Send this message on WhatsApp</b> to Leadnest CRM ({CRM_NUMBER_PRETTY}):</p>
          <div className="row between gap" style={{ alignItems: "center" }}>
            <code style={{ fontSize: 18, letterSpacing: 1 }}>{req.text}</code>
            <button type="button" className="link small" onClick={() => { navigator.clipboard?.writeText(req.text); setDone("Copied"); }}>Copy</button>
          </div>
          <a className="btn primary block" href={req.link} target="_blank" rel="noreferrer">Open WhatsApp and send</a>
          <p className="muted small">Waiting for your message… This page updates by itself once it arrives. The code works for {req.minutes} minutes.</p>
          {error && <div className="notice error small">{error}</div>}
          <button type="button" className="link small" onClick={stopEdit}>Cancel</button>
        </div>
      )}
    </section>
  );
}
