import { isApp } from "../lib/native";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSession } from "../context/Session";
import { supabase } from "../lib/supabase";
import { SOURCES, timeAgo } from "../lib/format";
import { planState, contactLink } from "../lib/plan";
import { PERIODS, TREND_SOURCES, fmtMinutes, type Custom, type OverviewData, type Period } from "../lib/overview";
import { PLANS } from "../components/PlanPicker";
import type { Project } from "../lib/types";
import GettingStarted from "../components/GettingStarted";
import AddMobilePrompt from "../components/AddMobilePrompt";

const PERIOD_KEY = "ln-overview-period";
const CUSTOM_KEY = "ln-overview-custom";
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); };
function savedCustom(): Custom {
  try { const c = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? ""); if (c?.from && c?.to) return c; } catch { /* ignore */ }
  const t = new Date(); const f = new Date(); f.setDate(f.getDate() - 29);
  return { from: ymd(f), to: ymd(t) };
}
const SRC_LABEL: Record<string, string> = { ...SOURCES, other: "Other" };
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const n = (x: number) => x.toLocaleString("en-IN");

export default function OverviewPage() {
  const { current, isAdmin, session, members } = useSession();
  const navigate = useNavigate();
  const ws = current!;
  const [period, setPeriod] = useState<Period>(() => (localStorage.getItem(PERIOD_KEY) as Period) || "30d");
  const [custom, setCustom] = useState<Custom>(savedCustom);
  const [draft, setDraft] = useState<Custom>(custom);
  const [project, setProject] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.from("projects").select("id, name, location").eq("workspace_id", ws.id).order("name")
      .then(({ data }) => setProjects((data ?? []) as Project[]));
  }, [ws.id]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    supabase.rpc("workspace_overview", {
      p_workspace: ws.id, p_period: period, p_project: project || null,
      ...(period === "custom" ? { p_from: custom.from, p_to: custom.to } : {}),
      p_only_user: isAdmin ? null : session!.user.id,
    }).then(({ data }) => { if (live) { setData(data as OverviewData); setLoading(false); } });
    return () => { live = false; };
  }, [ws.id, period, custom, project, isAdmin, session]);

  const periodLabel = period === "custom"
    ? (custom.from === custom.to ? `on ${fmtDay(custom.from)}` : `${fmtDay(custom.from)} – ${fmtDay(custom.to)}`)
    : PERIODS.find((p) => p.value === period)!.label.toLowerCase();
  const today = ymd(new Date());
  const draftOk = draft.from && draft.to && draft.from <= draft.to && draft.to <= today && draft.from >= "2020-01-01";
  const applyCustom = () => {
    if (!draftOk) return;
    setCustom(draft); localStorage.setItem(CUSTOM_KEY, JSON.stringify(draft));
  };
  const goLeads = (params: Record<string, string>) => {
    const q = new URLSearchParams({ ...(project ? { project } : {}), ...params });
    navigate(`/?${q}`);
  };

  return (
    <div className="page overview">
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="muted">{isAdmin ? "Everything in your CRM at a glance." : "Your leads and follow-ups at a glance."}</p>
        </div>
        <div className="row gap ov-controls">
          <div className="seg" role="tablist">
            {PERIODS.map((p) => (
              <button key={p.value} className={period === p.value ? "on" : ""}
                onClick={() => { setPeriod(p.value); localStorage.setItem(PERIOD_KEY, p.value); }}>{p.label}</button>
            ))}
          </div>
          {projects.length > 0 && (
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
        </div>
      </header>

      {period === "custom" && (
        <div className="custom-range card">
          <label>From<input type="date" value={draft.from} max={draft.to || today} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
          <label>To<input type="date" value={draft.to} min={draft.from} max={today} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
          <button className="btn primary" disabled={!draftOk || (draft.from === custom.from && draft.to === custom.to)} onClick={applyCustom}>Apply</button>
          <span className="muted small">
            {!draftOk && draft.from && draft.to ? "“From” must be on or before “To”, and not in the future." :
              `Showing ${periodLabel}. Compared with the same number of days just before.`}
          </span>
        </div>
      )}

      <AddMobilePrompt />
      <GettingStarted onAddLead={() => navigate("/?add=1")} />

      {!data ? <div className="card"><div className="spinner" /></div> : (
        <div className={`ov-body ${loading ? "dim" : ""}`}>
          <Kpis d={data} periodLabel={periodLabel} />

          <div className="ov-grid">
            <div className="ov-main">
              <section className="card">
                <div className="card-head"><h3>Lead pipeline</h3><span className="muted small">Leads received {periodLabel}, by how far they've got</span></div>
                <Funnel f={data.funnel} onPick={(status) => goLeads(status ? { status } : {})} />
              </section>

              <section className="card">
                <div className="card-head">
                  <h3>Leads by {data.trend_unit}</h3>
                  <span className="muted small">{period === "today" ? "Last 14 days" : `Coloured by source, ${periodLabel}`}</span>
                </div>
                <Trend d={data} />
              </section>

              <section className="card flush">
                <div className="card-head pad-x"><h3>Projects</h3><span className="muted small">Click a number to see those leads</span></div>
                <ProjectsTable d={data} goLeads={goLeads} />
              </section>

              <section className="card flush">
                <div className="card-head pad-x"><h3>Lead sources</h3><span className="muted small">Which sources bring leads that turn into visits and bookings</span></div>
                <SourcesTable d={data} goLeads={goLeads} />
              </section>

              {isAdmin && data.team.length > 0 && (
                <section className="card flush">
                  <div className="card-head pad-x"><h3>Team</h3><span className="muted small">{periodLabel[0].toUpperCase() + periodLabel.slice(1)}</span></div>
                  <TeamTable d={data} />
                </section>
              )}
            </div>

            <aside className="ov-side">
              <Attention d={data} />
              <Quality q={data.quality} />
              {isAdmin && <AccountCard />}
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- KPI tiles ---------- */
function Kpis({ d, periodLabel }: { d: OverviewData; periodLabel: string }) {
  const k = d.kpis, p = d.prev;
  const tiles: { label: string; value: string; delta: number | null; good: "up" | "down"; hint: string; sub?: string }[] = [
    { label: "New leads", value: n(k.leads), delta: change(k.leads, p.leads), good: "up", hint: `Leads received ${periodLabel}` },
    { label: "Contacted", value: `${pct(k.contacted, k.leads)}%`, sub: `${n(k.contacted)} of ${n(k.leads)}`, delta: diffPts(pct(k.contacted, k.leads), pct(p.contacted, p.leads)), good: "up", hint: "Leads your team has called, messaged or moved forward (junk excluded)" },
    { label: "First contact", value: fmtMinutes(k.first_contact_min), sub: "median time", delta: k.first_contact_min !== null && p.first_contact_min ? change(k.first_contact_min, p.first_contact_min) : null, good: "down", hint: "How long a lead waits before someone first contacts them. Under 5 minutes wins the most bookings." },
    { label: "Site visits", value: n(k.visits), delta: change(k.visits, p.visits), good: "up", hint: "Leads with a site visit scheduled or done, in negotiation, or booked" },
    { label: "Bookings", value: n(k.booked), delta: change(k.booked, p.booked), good: "up", hint: "Leads marked Booked" },
    { label: "Lead → booking", value: `${(k.leads ? (k.booked / k.leads) * 100 : 0).toFixed(1)}%`, delta: null, good: "up", hint: "Bookings as a share of leads received" },
  ];
  return (
    <section className="kpis">
      {tiles.map((t) => (
        <div key={t.label} className="kpi" title={t.hint}>
          <span className="kpi-label">{t.label}</span>
          <span className="kpi-value">{t.value}</span>
          <span className="kpi-foot">
            {t.delta !== null && t.delta !== 0 && (
              <span className={`delta ${(t.delta > 0) === (t.good === "up") ? "good" : "bad"}`}>
                {t.delta > 0 ? "▲" : "▼"} {Math.abs(t.delta)}{t.label === "Contacted" ? " pts" : "%"}
              </span>
            )}
            {t.delta === 0 && <span className="delta flat">No change</span>}
            <span className="muted">{t.sub ?? (t.delta !== null ? "vs previous period" : "")}</span>
          </span>
        </div>
      ))}
    </section>
  );
}
const change = (a: number, b: number) => (b ? Math.round(((a - b) / b) * 100) : null);
const diffPts = (a: number, b: number) => a - b;

/* ---------- Funnel ---------- */
function Funnel({ f, onPick }: { f: OverviewData["funnel"]; onPick: (status: string | null) => void }) {
  const steps = [
    { key: null, label: "Leads received", v: f.leads },
    { key: "contacted", label: "Contacted", v: f.contacted },
    { key: "qualified", label: "Qualified", v: f.qualified ?? f.visit_scheduled },
    { key: "site_visit_scheduled", label: "Visit scheduled", v: f.visit_scheduled },
    { key: "site_visit_done", label: "Visit done", v: f.visit_done },
    { key: "negotiation", label: "Negotiation", v: f.negotiation },
    { key: "booked", label: "Booked", v: f.booked },
  ];
  const max = Math.max(1, f.leads);
  return (
    <div className="funnel">
      {steps.map((s, i) => {
        const prev = i ? steps[i - 1].v : null;
        const drop = prev ? pct(prev - s.v, prev) : null;
        return (
          <button key={s.label} className="fn-row" onClick={() => onPick(s.key)} title={`${n(s.v)} leads · ${pct(s.v, f.leads)}% of all leads`}>
            <span className="fn-label">{s.label}</span>
            <span className="fn-track"><span className="fn-bar" style={{ width: `${Math.max(s.v ? 1.5 : 0, (s.v / max) * 100)}%` }} /></span>
            <span className="fn-val"><b>{n(s.v)}</b> <span className="muted small">{pct(s.v, f.leads)}%</span></span>
            <span className="fn-drop muted small">{drop !== null && drop > 0 ? `−${drop}%` : ""}</span>
          </button>
        );
      })}
      <div className="fn-foot muted small">
        <button className="link" onClick={() => onPick("lost")}>Lost: <b>{n(f.lost)}</b></button>
        <button className="link" onClick={() => onPick("junk")}>Junk / fake: <b>{n(f.junk)}</b> ({pct(f.junk, f.leads)}%)</button>
        <span>“−%” = leads that didn't reach the next step</span>
      </div>
    </div>
  );
}

/* ---------- Trend: stacked bars by source ---------- */
function Trend({ d }: { d: OverviewData }) {
  const [hover, setHover] = useState<number | null>(null);
  const present = TREND_SOURCES.filter((s) => d.trend.some((b) => b.counts[s] > 0));
  const totals = d.trend.map((b) => present.reduce((a, s) => a + b.counts[s], 0));
  const max = niceMax(Math.max(1, ...totals));
  const W = 720, H = 220, L = 34, B = 24, T = 8;
  const bw = (W - L) / Math.max(1, d.trend.length);
  const bar = Math.max(3, Math.min(28, bw - 4));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const every = Math.ceil(d.trend.length / 8);
  return (
    <div className="trend">
      <div className="legend">
        {present.map((s) => <span key={s}><i className={`sw sw-${s}`} />{SRC_LABEL[s]}</span>)}
      </div>
      <div className="trend-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="trend-svg" onMouseLeave={() => setHover(null)} role="img" aria-label="Leads over time by source">
          {ticks.map((t) => (
            <g key={t}><line x1={L} x2={W} y1={y(t)} y2={y(t)} className="grid" /><text x={L - 6} y={y(t) + 4} className="axis" textAnchor="end">{Math.round(t)}</text></g>
          ))}
          {d.trend.map((b, i) => {
            const x = L + i * bw + (bw - bar) / 2;
            let acc = 0;
            const segs = present.filter((s) => b.counts[s] > 0);
            return (
              <g key={b.bucket} onMouseEnter={() => setHover(i)}>
                <rect x={L + i * bw} y={T} width={bw} height={H - T - B} className={`hit ${hover === i ? "on" : ""}`} />
                {segs.map((s, j) => {
                  const v = b.counts[s];
                  const y1 = y(acc + v), h = y(acc) - y1;
                  acc += v;
                  const top = j === segs.length - 1;
                  return <path key={s} className={`seg-${s}`} d={roundedTop(x, y1, bar, Math.max(0, h - (j ? 1.5 : 0)), top ? Math.min(3, bar / 2) : 0)} />;
                })}
                {i % every === 0 && <text x={L + i * bw + bw / 2} y={H - 6} className="axis" textAnchor="middle">{b.label}</text>}
              </g>
            );
          })}
        </svg>
        {hover !== null && (
          <div className="tip" style={{ left: `${((L + hover * bw + bw / 2) / W) * 100}%` }}>
            <b>{d.trend_unit === "week" ? `Week of ${d.trend[hover].label}` : d.trend[hover].label}</b>
            <span className="tip-total">{totals[hover]} lead{totals[hover] === 1 ? "" : "s"}</span>
            {present.filter((s) => d.trend[hover].counts[s]).map((s) => (
              <span key={s} className="tip-row"><i className={`sw sw-${s}`} />{SRC_LABEL[s]}<b>{d.trend[hover].counts[s]}</b></span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
function niceMax(v: number) { const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  r = Math.min(r, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/* ---------- Tables ---------- */
function Num({ v, onClick, tone }: { v: number; onClick?: () => void; tone?: string }) {
  if (!v) return <span className="muted">0</span>;
  return onClick ? <button className={`num-link ${tone ?? ""}`} onClick={onClick}>{n(v)}</button> : <span className={tone}>{n(v)}</span>;
}

function ProjectsTable({ d, goLeads }: { d: OverviewData; goLeads: (p: Record<string, string>) => void }) {
  if (!d.projects.length) return <p className="muted pad">No leads in this period.</p>;
  const max = Math.max(1, ...d.projects.map((p) => p.leads));
  return (
    <div className="table-wrap">
      <table className="ov-table stack-mobile">
        <thead><tr>
          <th>Project</th><th className="r">Leads</th><th className="r" title="Still New: nobody has called yet">Not called</th><th className="r">Contacted</th>
          <th className="r" title="Open follow-ups due today or overdue">Follow-ups due</th><th className="r">Visits</th><th className="r">Booked</th><th className="r" title="Bookings ÷ leads">Conv.</th>
        </tr></thead>
        <tbody>
          {d.projects.map((p) => {
            const pq = p.id ? { project: p.id } : { project: "none" };
            return (
              <tr key={p.id ?? "none"}>
                <td>
                  <div className="cell-name">{p.name}</div>
                  {p.top_source && <div className="muted small">Mostly {SRC_LABEL[p.top_source] ?? p.top_source}</div>}
                  <div className="mini"><span style={{ width: `${(p.leads / max) * 100}%` }} /></div>
                </td>
                <td className="r"><Num v={p.leads} onClick={() => goLeads(pq)} /></td>
                <td className="r"><Num v={p.not_contacted} tone={p.not_contacted ? "warn" : ""} onClick={() => goLeads({ ...pq, status: "new" })} /></td>
                <td className="r"><Num v={p.contacted} /> <span className="muted small">{pct(p.contacted, p.leads)}%</span></td>
                <td className="r"><Num v={p.followups_due} tone={p.followups_due ? "warn" : ""} /></td>
                <td className="r"><Num v={p.visits} onClick={() => goLeads({ ...pq, status: "site_visit_scheduled" })} /></td>
                <td className="r"><Num v={p.booked} tone={p.booked ? "good" : ""} onClick={() => goLeads({ ...pq, status: "booked" })} /></td>
                <td className="r">{p.leads ? `${((p.booked / p.leads) * 100).toFixed(1)}%` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SourcesTable({ d, goLeads }: { d: OverviewData; goLeads: (p: Record<string, string>) => void }) {
  if (!d.sources.length) return <p className="muted pad">No leads in this period.</p>;
  const best = d.sources.filter((s) => s.leads >= 5).sort((a, b) => b.visits / b.leads - a.visits / a.leads)[0];
  return (
    <>
      <div className="table-wrap">
        <table className="ov-table stack-mobile">
          <thead><tr>
            <th>Source</th><th className="r">Leads</th><th>Contacted</th><th>Reached site visit</th><th className="r">Booked</th><th className="r">Junk</th>
          </tr></thead>
          <tbody>
            {d.sources.map((s) => (
              <tr key={s.source}>
                <td><span className={`src src-${s.source}`}>{SRC_LABEL[s.source] ?? s.source}</span></td>
                <td className="r"><Num v={s.leads} onClick={() => goLeads({ source: s.source })} /></td>
                <td><Rate v={pct(s.contacted, s.leads)} /></td>
                <td><Rate v={pct(s.visits, s.leads)} scale={50} /></td>
                <td className="r"><Num v={s.booked} tone={s.booked ? "good" : ""} /></td>
                <td className="r">{s.junk ? <span className={pct(s.junk, s.leads) >= 15 ? "warn" : ""}>{pct(s.junk, s.leads)}%</span> : <span className="muted">0%</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {best && <p className="insight small">✦ <b>{SRC_LABEL[best.source] ?? best.source}</b> leads reach a site visit most often ({pct(best.visits, best.leads)}%).</p>}
    </>
  );
}
function Rate({ v, scale = 100 }: { v: number; scale?: number }) {
  return <span className="rate"><span className="rate-track"><span style={{ width: `${Math.min(100, (v / scale) * 100)}%` }} /></span><span className="rate-v">{v}%</span></span>;
}

function TeamTable({ d }: { d: OverviewData }) {
  return (
    <div className="table-wrap">
      <table className="ov-table stack-mobile">
        <thead><tr>
          <th>Person</th><th className="r">Leads</th><th className="r">Contacted</th><th className="r">Calls logged</th>
          <th className="r">First contact</th><th className="r">Visits</th><th className="r">Booked</th>
        </tr></thead>
        <tbody>
          {d.team.map((t) => (
            <tr key={t.user_id}>
              <td><span className="avatar">{t.name.slice(0, 1).toUpperCase()}</span> {t.name}</td>
              <td className="r">{n(t.leads)}</td>
              <td className="r">{n(t.contacted)} <span className="muted small">{pct(t.contacted, t.leads)}%</span></td>
              <td className="r">{n(t.calls)}</td>
              <td className={`r ${t.first_contact_min !== null && t.first_contact_min > 30 ? "warn" : ""}`}>{fmtMinutes(t.first_contact_min)}</td>
              <td className="r">{n(t.visits)}</td>
              <td className="r"><Num v={t.booked} tone={t.booked ? "good" : ""} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Side panels ---------- */
function Attention({ d }: { d: OverviewData }) {
  const a = d.attention;
  const all = a.overdue + a.due_today + a.untouched;
  return (
    <section className="card attention">
      <div className="card-head"><h3>Needs attention</h3><Link className="small" to="/followups">Follow-ups →</Link></div>
      <div className="att-counts">
        <Link to="/followups" className={`att ${a.overdue ? "bad" : ""}`}><b>{n(a.overdue)}</b><span>Overdue</span></Link>
        <Link to="/followups" className="att"><b>{n(a.due_today)}</b><span>Due today</span></Link>
        <Link to="/?status=new" className={`att ${a.untouched ? "bad" : ""}`}><b>{n(a.untouched)}</b><span>New, not called</span></Link>
      </div>
      {all === 0 ? <p className="muted small">All caught up. Nothing waiting right now.</p> : (
        <ul className="att-list">
          {a.items.map((i) => (
            <li key={i.id + i.kind}>
              <Link to={`/?q=${encodeURIComponent(i.phone ?? i.name)}`}>
                <span className={`att-dot ${i.kind}`} />
                <span className="att-name"><b>{i.name}</b><span className="muted small">{i.project ?? "No project"}</span></span>
                <span className={`small ${i.kind === "today" ? "muted" : "warn"}`}>
                  {i.kind === "overdue" ? `Overdue ${timeAgo(i.at).replace(" ago", "")}` : i.kind === "untouched" ? `Waiting ${timeAgo(i.at).replace(" ago", "")}` :
                    new Date(i.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Quality({ q }: { q: OverviewData["quality"] }) {
  const total = q.hot + q.warm + q.cold + q.unscored;
  const parts = [
    { k: "hot", label: "Hot", v: q.hot }, { k: "warm", label: "Warm", v: q.warm },
    { k: "cold", label: "Cold", v: q.cold }, { k: "unscored", label: "Not scored", v: q.unscored },
  ];
  return (
    <section className="card">
      <div className="card-head"><h3><span className="ai-mark">✦</span> Lead quality</h3><span className="muted small">AI score</span></div>
      {!total ? <p className="muted small">No leads in this period.</p> : (
        <>
          <div className="qbar">{parts.filter((p) => p.v).map((p) => <span key={p.k} className={`q-${p.k}`} style={{ flexGrow: p.v }} title={`${p.label}: ${p.v}`} />)}</div>
          <div className="qlegend">
            {parts.map((p) => <span key={p.k}><i className={`q-${p.k}`} />{p.label} <b>{n(p.v)}</b> <span className="muted">{pct(p.v, total)}%</span></span>)}
          </div>
        </>
      )}
    </section>
  );
}

type Usage = { bucket: "action" | "ask" | "score"; used: number; lim: number };
function AccountCard() {
  const { current } = useSession();
  const ws = current!;
  const [ai, setAi] = useState<Usage[] | null>(null);
  const [plan, setPlan] = useState<{ seats_used: number; seats_limit: number; sources_used: number; sources_limit: number } | null>(null);
  useEffect(() => {
    supabase.rpc("ai_usage_status", { p_workspace: ws.id }).then(({ data }) => setAi((data ?? []) as Usage[]));
    supabase.rpc("plan_usage", { p_workspace: ws.id }).then(({ data }) => setPlan((data as any)?.[0] ?? null));
  }, [ws.id]);
  const st = planState(ws);
  const tier = PLANS.find((p) => p.tier === (ws.ai_tier ?? "pro"));
  const trial = ws.plan !== "active";
  const ends = trial ? ws.trial_ends_at : ws.paid_until;
  const total = trial ? 14 : ws.billing_cycle === "yearly" ? 365 : 30;
  const left = st.daysLeft ?? 0;
  const resets = useMemo(() => { const r = new Date(); r.setMonth(r.getMonth() + 1, 1); return r; }, []);
  const LBL: Record<Usage["bucket"], string> = { action: "WhatsApp drafts & notes", ask: "Ask AI questions", score: "Lead scoring runs" };
  return (
    <section className="card account">
      <div className="card-head"><h3>Your plan</h3><Link className="small" to="/settings">Manage →</Link></div>
      <div className="acct-plan">
        <div>
          <b className="acct-name">{trial ? "Free trial" : `${tier?.name ?? "Pro"} plan`}</b>
          <span className="muted small">{trial ? "All Pro features" : `₹${n(ws.billing_cycle === "yearly" ? tier?.yearly ?? 0 : tier?.monthly ?? 0)} / ${ws.billing_cycle === "yearly" ? "year" : "month"} + GST`}</span>
        </div>
        <div className={`acct-days ${st.tone}`}><b>{Math.max(0, left)}</b><span>day{left === 1 ? "" : "s"} left</span></div>
      </div>
      <div className="usage-bar thin"><span style={{ width: `${Math.max(2, Math.min(100, (left / total) * 100))}%` }} /></div>
      <p className="muted small acct-renew">
        {ends ? `${trial ? "Trial ends" : ws.sub_status === "cancelled" ? "Ends" : "Renews"} on ${new Date(ends).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}
      </p>

      <h4 className="acct-sub">AI credits this month <span className="muted small">· reset {resets.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span></h4>
      {(["action", "ask", "score"] as const).map((b) => {
        const r = ai?.find((x) => x.bucket === b) ?? { used: 0, lim: 0 };
        const p = r.lim ? Math.min(100, Math.round((r.used / r.lim) * 100)) : 0;
        return (
          <div key={b} className="usage-row compact">
            <div className="usage-top"><span>{LBL[b]}</span><span className="muted small"><b>{n(Math.max(0, r.lim - r.used))}</b> left of {n(r.lim)}</span></div>
            <div className={`usage-bar ${p >= 100 ? "full" : p >= 80 ? "high" : ""}`}><span style={{ width: `${p}%` }} /></div>
          </div>
        );
      })}

      {plan && (
        <div className="acct-limits small">
          <span>Team <b>{plan.seats_used} / {plan.seats_limit}</b></span>
          <span>Lead sources <b>{plan.sources_used} / {plan.sources_limit >= 1000 ? "∞" : plan.sources_limit}</b></span>
        </div>
      )}
      {(trial || st.tone !== "ok") && !isApp && <a className="btn primary small" href="/settings?plans=1">Choose a plan</a>}
    </section>
  );
}

