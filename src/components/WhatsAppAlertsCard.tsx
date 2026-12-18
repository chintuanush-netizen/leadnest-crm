import { useEffect, useRef, useState, type FormEvent } from "react";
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

interface AlertProfile { phone: string | null; wa_alert_phone: string | null; whatsapp_new_leads: boolean }

/** Per-person WhatsApp number (verified by OTP) + consent for new/assigned lead alerts. */
export default function WhatsAppAlertsCard() {
  const { session } = useSession();
  const uid = session!.user.id;
  const [p, setP] = useState<AlertProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const [num, setNum] = useState("");
  const [agree, setAgree] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);

  async function load() {
    const { data } = await supabase.from("profiles").select("phone, wa_alert_phone, whatsapp_new_leads").eq("id", uid).maybeSingle();
    setP((data as AlertProfile) ?? { phone: null, wa_alert_phone: null, whatsapp_new_leads: false });
  }
  useEffect(() => { load(); }, [uid]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => { if (sentTo) codeRef.current?.focus(); }, [sentTo]);

  function startEdit() {
    setEditing(true); setSentTo(null); setCode(""); setError(""); setDone("");
    setNum(""); setAgree(false);
  }
  function stopEdit() { setEditing(false); setSentTo(null); setError(""); }

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true); setError("");
    try { return await fn(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!agree) return setError("Tick \"I agree to get lead alerts on WhatsApp\" to continue.");
    const ten = tenDigits(sentTo ?? num);
    if (!ten) return setError("Enter a 10-digit Indian mobile number");
    const r = await run(() => call<{ verified?: boolean; phone?: string; sent_to?: string }>({ action: "send", phone: ten, consent: true }));
    if (!r) return;
    if (r.verified) { await finish("WhatsApp lead alerts are on for " + prettyPhone(r.phone)); return; }
    setSentTo(r.sent_to ?? null); setCode(""); setWait(30);
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => call<{ phone: string }>({ action: "verify", code }));
    if (r) await finish("Number verified. You'll get new lead alerts on WhatsApp at " + prettyPhone(r.phone));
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
      ) : !sentTo ? (
        <form className="phone-otp" onSubmit={send}>
          <label>WhatsApp number for lead alerts
            <div className="phone-input">
              <span className="cc">+91</span>
              <input value={num} onChange={(e) => setNum(e.target.value)} inputMode="numeric" autoComplete="tel-national"
                placeholder="98765 43210" maxLength={14} autoFocus required />
            </div>
          </label>
          <label className="check">
            <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); setError(""); }} />
            <span><b>I agree to get lead alerts on WhatsApp</b><br />
              <span className="muted small">From the Leadnest CRM number. You can turn this off any time.</span></span>
          </label>
          {error && <div className="notice error small">{error}</div>}
          <button className="btn primary block" disabled={busy || !agree}>{busy ? "Sending…" : "Send OTP on WhatsApp"}</button>
          {loginTen && loginTen !== tenDigits(p.wa_alert_phone ?? "") && (
            <button type="button" className="btn ghost block" disabled={busy || !agree} onClick={useLogin}>
              Use my login number {prettyPhone(p.phone)} (already verified)
            </button>
          )}
          <button type="button" className="link small" onClick={stopEdit}>Cancel</button>
        </form>
      ) : (
        <form className="phone-otp" onSubmit={verify}>
          <p className="small">We sent a 6-digit code on WhatsApp to <b>{prettyPhone(sentTo)}</b>.{" "}
            <button type="button" className="link small" onClick={() => { setSentTo(null); setError(""); }}>Change number</button></p>
          <label>Code
            <input ref={codeRef} className="otp-input" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" required />
          </label>
          {error && <div className="notice error small">{error}</div>}
          <button className="btn primary block" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Verify number"}</button>
          <button type="button" className="btn ghost block" disabled={busy || wait > 0} onClick={() => send()}>
            {wait > 0 ? `Resend code in ${wait}s` : "Resend code"}
          </button>
          <button type="button" className="link small" onClick={stopEdit}>Cancel</button>
        </form>
      )}
    </section>
  );
}
