import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { timeAgo } from "../lib/format";
import { META_RESULTS_GUIDE } from "../lib/metaGuide";

/** Sends lead results (qualified, site visits, bookings) back to Meta so ads find better buyers. */

const STAGES: { key: string; label: string; hint?: string }[] = [
  { key: "lead", label: "New lead" },
  { key: "qualified", label: "Qualified" },
  { key: "site_visit_scheduled", label: "Site visit scheduled" },
  { key: "site_visit_done", label: "Site visit done" },
  { key: "negotiation", label: "Negotiation" },
  { key: "booked", label: "Booked" },
];
const DEFAULT = ["lead", "qualified", "site_visit_scheduled", "site_visit_done", "booked"];
const label = (k: string) => STAGES.find((s) => s.key === k)?.label ?? k;

interface Cfg { dataset_id: string; enabled: boolean; stages: string[]; test_event_code: string | null; last_sent_at: string | null; last_error: string | null }
interface Ev { stage: string; ok: boolean | null; response: string | null; sent_at: string; leads: { name: string | null } | null }

async function call(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("meta-capi", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context.json()).error ?? msg; } catch { /* keep generic */ }
    throw new Error(msg);
  }
  return data;
}

/** Copy / WhatsApp the setup steps to whoever runs the client's Meta ads. */
function GuideForAdsPerson() {
  const [copied, setCopied] = useState(false);
  const wa = `https://wa.me/?text=${encodeURIComponent(META_RESULTS_GUIDE)}`;
  async function copy() {
    try { await navigator.clipboard.writeText(META_RESULTS_GUIDE); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    catch { window.prompt("Copy these instructions:", META_RESULTS_GUIDE); }
  }
  return (
    <details className="capi-guide">
      <summary>Someone else runs your Meta ads? Send them the setup steps</summary>
      <div className="row gap wrap">
        <button type="button" className="btn small" onClick={copy}>{copied ? "Copied ✓" : "Copy instructions"}</button>
        <a className="btn small ghost" href={wa} target="_blank" rel="noreferrer">Send on WhatsApp</a>
      </div>
      <pre className="capi-guide-text">{META_RESULTS_GUIDE}</pre>
    </details>
  );
}

export default function MetaResultsCard({ wsId, hasMeta, onConnectMeta }: { wsId: string; hasMeta: boolean; onConnectMeta: () => void }) {
  const [cfg, setCfg] = useState<Cfg | null | undefined>(undefined);
  const [events, setEvents] = useState<Ev[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [f, setF] = useState({ dataset: "", token: "", test: "", stages: DEFAULT });

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const [{ data: c }, { data: ev }, { data: all }] = await Promise.all([
      supabase.from("meta_capi").select("dataset_id, enabled, stages, test_event_code, last_sent_at, last_error").eq("workspace_id", wsId).maybeSingle(),
      supabase.from("capi_events").select("stage, ok, response, sent_at, leads(name)").eq("workspace_id", wsId).order("sent_at", { ascending: false }).limit(8),
      supabase.from("capi_events").select("stage").eq("workspace_id", wsId).eq("ok", true).gte("sent_at", since),
    ]);
    setCfg((c as Cfg) ?? null);
    setEvents((ev ?? []) as unknown as Ev[]);
    const n: Record<string, number> = {};
    for (const r of all ?? []) n[r.stage] = (n[r.stage] ?? 0) + 1;
    setCounts(n);
  }, [wsId]);
  useEffect(() => { load(); }, [load]);

  function startEdit() {
    setF({ dataset: cfg?.dataset_id ?? "", token: "", test: cfg?.test_event_code ?? "", stages: cfg?.stages ?? DEFAULT });
    setMsg(null); setEditing(true);
  }

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const t = await fn(); if (t) setMsg({ ok: true, text: t }); await load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Something went wrong" }); }
    setBusy(false);
  }

  const save = () => run(async () => {
    const r = await call({ action: "save", workspace_id: wsId, dataset_id: f.dataset, access_token: f.token || undefined, test_event_code: f.test || null, stages: f.stages });
    setEditing(false);
    return `Connected${r?.dataset_name ? ` to "${r.dataset_name}"` : ""}. Results will now go to Meta automatically.`;
  });

  if (cfg === undefined) return null;
  const connected = !!cfg && !editing;

  return (
    <section className="card meta-results">
      <div className="row between wrap gap">
        <div>
          <h2>Send results back to Meta</h2>
          <p className="muted small">When a Meta lead becomes Qualified, books a site visit or buys, we tell Meta. Switch your campaigns to the
            <b> Conversion leads</b> goal and Meta looks for more people like your real buyers.</p>
        </div>
        {cfg && <span className={`pill ${cfg.enabled ? "green" : "gray"}`}>{cfg.enabled ? "Live" : "Paused"}</span>}
      </div>

      {msg && <div className={`notice small ${msg.ok ? "ok" : "error"}`}>{msg.text}</div>}

      {connected ? (
        <>
          <div className="capi-stats">
            {cfg!.stages.map((s) => (
              <div key={s}><b>{counts[s] ?? 0}</b><span className="muted small">{label(s)}</span></div>
            ))}
          </div>
          <p className="muted small">Sent in the last 30 days · Dataset {cfg!.dataset_id}{cfg!.last_sent_at ? ` · last sent ${timeAgo(cfg!.last_sent_at)}` : ""}
            {cfg!.test_event_code ? " · test mode (events show under Test events in Events Manager)" : ""}</p>
          {cfg!.last_error && <div className="notice warn small">Last error from Meta: {cfg!.last_error}</div>}
          {events.length > 0 && (
            <ul className="capi-log">
              {events.map((e, i) => (
                <li key={i}>
                  <span className={`pill ${e.ok ? "green" : "red"}`}>{label(e.stage)}</span>
                  <span className="grow ellipsis">{e.leads?.name || "Lead"}</span>
                  <span className="muted small">{e.ok ? timeAgo(e.sent_at) : "failed"}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="row gap wrap">
            <button className="btn small" disabled={busy || !cfg!.enabled} onClick={() => run(async () => {
              const r = await call({ action: "backfill", workspace_id: wsId });
              return r.sent || r.failed ? `Sent ${r.sent} result${r.sent === 1 ? "" : "s"}${r.failed ? `, ${r.failed} failed${r.error ? ` (${r.error})` : ""}` : ""}.` : "Nothing new to send from the last 7 days.";
            })}>Send last 7 days</button>
            <button className="btn small ghost" disabled={busy} onClick={startEdit}>Edit</button>
            <button className="btn small ghost" disabled={busy} onClick={() => run(async () => { await call({ action: "set_enabled", workspace_id: wsId, enabled: !cfg!.enabled }); })}>
              {cfg!.enabled ? "Pause" : "Resume"}</button>
            <button className="link small danger" disabled={busy} onClick={() => confirm("Stop sending results to Meta and remove the token?") && run(async () => {
              await call({ action: "disconnect", workspace_id: wsId }); return "Disconnected.";
            })}>Disconnect</button>
          </div>
        </>
      ) : !editing && !hasMeta ? (
        <div className="notice small">
          First connect <b>Meta Lead Ads</b> so your Facebook and Instagram leads come into the CRM. Then come back here to send their results to Meta.
          <div className="row" style={{ marginTop: 10 }}><button className="btn primary small" onClick={onConnectMeta}>Connect Meta Lead Ads</button></div>
        </div>
      ) : !editing ? (
        <div className="row"><button className="btn primary small" onClick={startEdit}>Set up</button></div>
      ) : (
        <form className="capi-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <details className="help">
            <summary>Where do I find these? (2 minutes)</summary>
            <ol className="small">
              <li>Open <a href="https://business.facebook.com/events_manager2" target="_blank" rel="noreferrer">Meta Events Manager</a> and pick the dataset (pixel) of the ad account that runs your lead ads. No dataset? Click <b>Connect data → CRM</b> to create one.</li>
              <li><b>Dataset ID</b>: shown under the dataset name (a long number).</li>
              <li><b>Access token</b>: Settings → Conversions API → <b>Generate access token</b>. Copy it and paste it below.</li>
              <li>Optional: to check events first, copy a code from <b>Test events</b> into "Test event code". Clear it later to go live.</li>
            </ol>
          </details>
          <label>Dataset ID<input value={f.dataset} onChange={(e) => setF({ ...f, dataset: e.target.value.replace(/\D/g, "") })} inputMode="numeric" placeholder="e.g. 123456789012345" required /></label>
          <label>Access token{cfg && <span className="muted small"> (leave empty to keep the saved one)</span>}
            <input type="password" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} autoComplete="off" required={!cfg} placeholder={cfg ? "••••••••" : "Paste from Events Manager"} /></label>
          <fieldset className="capi-stages">
            <legend className="small">Send these stages</legend>
            {STAGES.map((s) => (
              <label key={s.key} className="check">
                <input type="checkbox" checked={f.stages.includes(s.key)}
                  onChange={(e) => setF({ ...f, stages: e.target.checked ? [...f.stages, s.key] : f.stages.filter((x) => x !== s.key) })} />
                {s.label}{s.hint && <span className="muted small"> ({s.hint})</span>}
              </label>
            ))}
          </fieldset>
          <label>Test event code <span className="muted small">(optional)</span><input value={f.test} onChange={(e) => setF({ ...f, test: e.target.value })} placeholder="TEST12345" /></label>
          <div className="row gap">
            <button className="btn primary" disabled={busy || f.stages.length === 0}>{busy ? "Checking with Meta…" : "Connect"}</button>
            <button type="button" className="btn ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
          </div>
          <p className="muted small">Only Meta leads are sent, identified by Meta's lead ID. Phone numbers and emails are encrypted (SHA-256) before sending.</p>
        </form>
      )}

      <GuideForAdsPerson />
    </section>
  );
}
