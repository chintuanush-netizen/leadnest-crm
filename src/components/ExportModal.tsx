import { useMemo, useState } from "react";
import type { Lead } from "../lib/types";
import { download, SOURCES, toCsv } from "../lib/format";

export type ExportQuery = (from: string | null, to: string | null, withFilters: boolean, sources: string[]) => any;

interface Props {
  buildQuery: ExportQuery;
  toRow: (l: Lead) => Record<string, unknown>;
  filtersActive: boolean;
  initialSource?: string;
  onClose: () => void;
}

const day = (offset = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d; };
const monthStart = (offset = 0) => { const d = day(); d.setDate(1); d.setMonth(d.getMonth() + offset); return d; };
const quarterStart = (offset = 0) => { const d = monthStart(); d.setMonth(Math.floor(d.getMonth() / 3) * 3 + offset * 3); return d; };
const yearsAgo = (n: number) => { const d = day(1); d.setFullYear(d.getFullYear() - n); return d; };

/** [from, to) — `to` is exclusive; null means open-ended. */
type Preset = { key: string; label: string; range: () => [Date | null, Date | null] };
const PRESETS: Preset[] = [
  { key: "today", label: "Today", range: () => [day(), null] },
  { key: "yesterday", label: "Yesterday", range: () => [day(-1), day()] },
  { key: "y_today", label: "Yesterday & today", range: () => [day(-1), null] },
  { key: "7d", label: "Last 7 days", range: () => [day(-6), null] },
  { key: "15d", label: "Last 15 days", range: () => [day(-14), null] },
  { key: "30d", label: "Last 30 days", range: () => [day(-29), null] },
  { key: "this_month", label: "This month", range: () => [monthStart(), null] },
  { key: "last_month", label: "Last month", range: () => [monthStart(-1), monthStart()] },
  { key: "this_q", label: "This quarter", range: () => [quarterStart(), null] },
  { key: "last_q", label: "Last quarter", range: () => [quarterStart(-1), quarterStart()] },
  { key: "this_year", label: "This year", range: () => { const d = day(); d.setMonth(0, 1); return [d, null]; } },
  { key: "1y", label: "Last 1 year", range: () => [yearsAgo(1), null] },
  { key: "2y", label: "Last 2 years", range: () => [yearsAgo(2), null] },
  { key: "all", label: "All time", range: () => [null, null] },
];

const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function ExportModal({ buildQuery, toRow, filtersActive, initialSource, onClose }: Props) {
  const [sources, setSources] = useState<string[]>(initialSource ? [initialSource] : []); // [] = all sources
  const toggleSource = (k: string) => setSources((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  const [preset, setPreset] = useState("this_month");
  const [from, setFrom] = useState(iso(monthStart()));
  const [to, setTo] = useState(iso(day()));
  const [withFilters, setWithFilters] = useState(filtersActive);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const range = useMemo((): [Date | null, Date | null] => {
    if (preset === "custom") {
      const f = from ? new Date(from + "T00:00:00") : null;
      const t = to ? new Date(to + "T00:00:00") : null;
      if (t) t.setDate(t.getDate() + 1); // include the whole "to" day
      return [f, t];
    }
    return PRESETS.find((p) => p.key === preset)!.range();
  }, [preset, from, to]);

  const label = range[0] || range[1]
    ? `${range[0] ? fmt(range[0]) : "the beginning"} → ${range[1] ? fmt(new Date(range[1].getTime() - 1)) : "today"}`
    : "every lead ever received";

  async function run() {
    setBusy(true); setMsg("");
    const all: Lead[] = [];
    const STEP = 1000;
    for (let i = 0; ; i += STEP) {
      const { data, error } = await buildQuery(range[0]?.toISOString() ?? null, range[1]?.toISOString() ?? null, withFilters, sources).range(i, i + STEP - 1);
      if (error) { setMsg(error.message); setBusy(false); return; }
      all.push(...((data ?? []) as Lead[]));
      setMsg(`Fetched ${all.length.toLocaleString("en-IN")} leads…`);
      if (!data || data.length < STEP || all.length >= 50000) break;
    }
    if (!all.length) { setMsg("No leads in this date range."); setBusy(false); return; }

    // Every row gets every column (form answers differ between forms).
    const rows = all.map(toRow);
    const cols: string[] = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    const filled = rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? ""])));

    const period = preset === "custom" ? `${from || "start"}_to_${to || "today"}` : preset.replace(/_/g, "-");
    const name = sources.length ? `${sources.join("-")}-${period}` : period;
    download(`leads-${name}-${iso(new Date())}.csv`, toCsv(filled));
    setMsg(`Downloaded ${all.length.toLocaleString("en-IN")} leads.`);
    setBusy(false);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row between export-head">
          <h2>Export leads</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="section-label export-sub">Period (when the lead was received)</div>

        <div className="preset-grid">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" className={`chip ${preset === p.key ? "on" : ""}`} onClick={() => setPreset(p.key)}>{p.label}</button>
          ))}
          <button type="button" className={`chip ${preset === "custom" ? "on" : ""}`} onClick={() => setPreset("custom")}>📅 Custom dates</button>
        </div>

        {preset === "custom" && (
          <div className="field-grid">
            <label>From<input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To<input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        )}

        <div className="section-label export-sub">Lead source</div>
        <div className="preset-grid">
          <button type="button" className={`chip ${sources.length === 0 ? "on" : ""}`} onClick={() => setSources([])}>All sources</button>
          {Object.entries(SOURCES).map(([k, v]) => (
            <button key={k} type="button" className={`chip ${sources.includes(k) ? "on" : ""}`} onClick={() => toggleSource(k)}>
              {sources.includes(k) ? "✓ " : ""}{v}
            </button>
          ))}
        </div>

        <div className="export-range">Exporting: <b>{sources.length ? sources.map((k) => SOURCES[k] ?? k).join(" + ") : "All sources"}</b> leads from <b>{label}</b></div>

        {filtersActive ? (
          <label className="check small">
            <input type="checkbox" checked={withFilters} onChange={(e) => setWithFilters(e.target.checked)} />
            <span>Also apply my current filters on the Leads page (status, project, owner, search)</span>
          </label>
        ) : (
          <p className="muted small export-note">All leads in this period are exported. To narrow by project, status or owner, set those filters on the Leads page first.</p>
        )}

        {msg && <div className="notice small">{msg}</div>}

        <div className="row gap end export-foot">
          <button className="btn ghost" onClick={onClose}>Close</button>
          <button className="btn primary" onClick={run} disabled={busy || (preset === "custom" && !from && !to)}>{busy ? "Preparing…" : "Download CSV"}</button>
        </div>
      </div>
    </div>
  );
}
