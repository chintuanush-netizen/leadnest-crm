// Overview dashboard: one data shape for the whole page.
// Live: computed by the `workspace_overview` database function.
// Demo: computed here in the browser from the sample data (same definitions).

export type Period = "today" | "7d" | "30d" | "this_month" | "last_month" | "90d" | "custom";
export interface Custom { from: string; to: string } // yyyy-mm-dd, both days included

export const PERIODS: { value: Period; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "90d", label: "Last 90 days" },
  { value: "custom", label: "Custom" },
];

/** [from, to) for a period, plus the equally long period just before it. */
export function periodRange(p: Period, now = new Date(), custom?: Custom | null): { from: Date; to: Date; prevFrom: Date; prevTo: Date } {
  const sod = new Date(now); sod.setHours(0, 0, 0, 0);
  const day = 864e5;
  let from: Date, to: Date;
  switch (p) {
    case "today": from = sod; to = new Date(sod.getTime() + day); break;
    case "7d": from = new Date(sod.getTime() - 6 * day); to = new Date(sod.getTime() + day); break;
    case "30d": from = new Date(sod.getTime() - 29 * day); to = new Date(sod.getTime() + day); break;
    case "90d": from = new Date(sod.getTime() - 89 * day); to = new Date(sod.getTime() + day); break;
    case "this_month": from = new Date(sod.getFullYear(), sod.getMonth(), 1); to = new Date(sod.getTime() + day); break;
    case "last_month": from = new Date(sod.getFullYear(), sod.getMonth() - 1, 1); to = new Date(sod.getFullYear(), sod.getMonth(), 1); break;
    case "custom": {
      const [fy, fm, fd] = (custom?.from ?? "").split("-").map(Number);
      const [ty, tm, td] = (custom?.to ?? "").split("-").map(Number);
      from = fy ? new Date(fy, fm - 1, fd) : new Date(sod.getTime() - 29 * day);
      to = ty ? new Date(ty, tm - 1, td + 1) : new Date(sod.getTime() + day);
      break;
    }
  }
  const len = to.getTime() - from.getTime();
  // month periods compare with the previous calendar month
  if (p === "this_month" || p === "last_month") {
    const pf = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    const pt = p === "this_month" ? new Date(pf.getTime() + len) : from;
    return { from, to, prevFrom: pf, prevTo: pt };
  }
  return { from, to, prevFrom: new Date(from.getTime() - len), prevTo: from };
}

export interface Kpis {
  leads: number; contacted: number; visits: number; booked: number;
  first_contact_min: number | null; // median minutes from lead arriving to first contact
}

export interface OverviewData {
  kpis: Kpis;
  prev: Kpis;
  funnel: { leads: number; contacted: number; qualified?: number; visit_scheduled: number; visit_done: number; negotiation: number; booked: number; lost: number; junk: number };
  projects: { id: string | null; name: string; leads: number; not_contacted: number; contacted: number; followups_due: number; visits: number; booked: number; top_source: string | null }[];
  trend: { bucket: string; label: string; counts: Record<string, number> }[];
  trend_unit: "day" | "week" | "month";
  sources: { source: string; leads: number; contacted: number; visits: number; booked: number; junk: number }[];
  attention: {
    overdue: number; due_today: number; untouched: number;
    items: { id: string; name: string; phone: string | null; kind: "overdue" | "today" | "untouched"; at: string; project: string | null }[];
  };
  team: { user_id: string; name: string; leads: number; contacted: number; calls: number; visits: number; booked: number; first_contact_min: number | null }[];
  quality: { hot: number; warm: number; cold: number; unscored: number };
}

export const TREND_SOURCES = ["meta", "google", "website", "portal", "whatsapp", "other"] as const;
export const srcGroup = (s: string) => ((TREND_SOURCES as readonly string[]).includes(s) ? s : "other");

const VISIT = new Set(["site_visit_scheduled", "site_visit_done", "negotiation", "booked"]);
const DONE = new Set(["site_visit_done", "negotiation", "booked"]);
const NEG = new Set(["negotiation", "booked"]);
const CLOSED = new Set(["booked", "lost", "junk"]);
const TOUCH = new Set(["status", "call", "note", "whatsapp"]);

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

type L = { id: string; name: string | null; phone: string | null; project_id: string | null; source: string; status: string; assigned_to: string | null; next_follow_up: string | null; ai_score?: string | null; created_at: string };
type A = { lead_id: string; actor_id: string | null; type: string; created_at: string };

/** Same definitions as the SQL function. `onlyUser` = agent view (their own leads). */
export function computeOverview(input: {
  leads: L[]; activities: A[]; projects: { id: string; name: string }[];
  members: { user_id: string; name: string }[];
  period: Period; custom?: Custom | null; project: string | null; onlyUser: string | null; now?: Date;
}): OverviewData {
  const now = input.now ?? new Date();
  const { from, to, prevFrom, prevTo } = periodRange(input.period, now, input.custom);
  const scoped = input.leads.filter((l) =>
    (!input.project || (input.project === "none" ? !l.project_id : l.project_id === input.project)) &&
    (!input.onlyUser || l.assigned_to === input.onlyUser));
  const inRange = (l: L, a: Date, b: Date) => { const t = new Date(l.created_at).getTime(); return t >= a.getTime() && t < b.getTime(); };
  const cur = scoped.filter((l) => inRange(l, from, to));
  const prv = scoped.filter((l) => inRange(l, prevFrom, prevTo));

  // first human touch per lead
  const firstTouch = new Map<string, { at: number; by: string | null }>();
  for (const a of input.activities) {
    if (!a.actor_id || !TOUCH.has(a.type)) continue;
    const t = new Date(a.created_at).getTime();
    const f = firstTouch.get(a.lead_id);
    if (!f || t < f.at) firstTouch.set(a.lead_id, { at: t, by: a.actor_id });
  }
  const ftMin = (l: L) => { const f = firstTouch.get(l.id); return f ? Math.max(0, (f.at - new Date(l.created_at).getTime()) / 60000) : null; };

  const kpis = (ls: L[]): Kpis => ({
    leads: ls.length,
    contacted: ls.filter((l) => l.status !== "new" && l.status !== "junk").length,
    visits: ls.filter((l) => VISIT.has(l.status)).length,
    booked: ls.filter((l) => l.status === "booked").length,
    first_contact_min: median(ls.map(ftMin).filter((x): x is number => x !== null)),
  });

  const funnel = {
    leads: cur.length,
    contacted: cur.filter((l) => l.status !== "new" && l.status !== "junk").length,
    qualified: cur.filter((l) => ["qualified", "site_visit_scheduled", "site_visit_done", "negotiation", "booked"].includes(l.status)).length,
    visit_scheduled: cur.filter((l) => VISIT.has(l.status)).length,
    visit_done: cur.filter((l) => DONE.has(l.status)).length,
    negotiation: cur.filter((l) => NEG.has(l.status)).length,
    booked: cur.filter((l) => l.status === "booked").length,
    lost: cur.filter((l) => l.status === "lost").length,
    junk: cur.filter((l) => l.status === "junk").length,
  };

  const eod = new Date(now); eod.setHours(23, 59, 59, 999);
  const open = (l: L) => !CLOSED.has(l.status);
  const due = (l: L) => open(l) && l.next_follow_up && new Date(l.next_follow_up) <= eod;

  const pname = new Map(input.projects.map((p) => [p.id, p.name]));
  const projIds = [...new Set([...input.projects.map((p) => p.id), ...cur.map((l) => l.project_id)])]
    .filter((id) => !input.project || id === (input.project === "none" ? null : input.project));
  const projects = projIds.map((id) => {
    const ls = cur.filter((l) => l.project_id === id);
    const all = scoped.filter((l) => l.project_id === id);
    const bySrc = new Map<string, number>();
    ls.forEach((l) => bySrc.set(l.source, (bySrc.get(l.source) ?? 0) + 1));
    const top = [...bySrc.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return {
      id, name: id ? pname.get(id) ?? "Project" : "No project",
      leads: ls.length,
      not_contacted: ls.filter((l) => l.status === "new").length,
      contacted: ls.filter((l) => l.status !== "new" && l.status !== "junk").length,
      followups_due: all.filter(due).length,
      visits: ls.filter((l) => VISIT.has(l.status)).length,
      booked: ls.filter((l) => l.status === "booked").length,
      top_source: top,
    };
  }).filter((p) => p.leads || p.followups_due || p.id).sort((a, b) => b.leads - a.leads);

  // trend buckets
  const days = Math.round((to.getTime() - from.getTime()) / 864e5);
  const unit: "day" | "week" | "month" = days > 370 ? "month" : days > 62 ? "week" : "day";
  const tFrom = days <= 1 ? new Date(to.getTime() - 14 * 864e5) : from; // "Today" shows the last 14 days for context
  const starts: Date[] = [];
  for (let d = new Date(tFrom); d < to;) {
    starts.push(new Date(d));
    if (unit === "month") d = new Date(d.getFullYear(), d.getMonth() + 1, d.getDate());
    else d = new Date(d.getTime() + (unit === "week" ? 7 : 1) * 864e5);
  }
  const trend: OverviewData["trend"] = starts.map((d) => ({
    bucket: d.toISOString(),
    label: unit === "month" ? d.toLocaleDateString("en-IN", { month: "short", year: "2-digit" }) : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
    counts: Object.fromEntries(TREND_SOURCES.map((s) => [s, 0])),
  }));
  for (const l of scoped) {
    const t = new Date(l.created_at).getTime();
    if (t < tFrom.getTime() || t >= to.getTime()) continue;
    let i = starts.length - 1;
    while (i > 0 && starts[i].getTime() > t) i--;
    trend[i].counts[srcGroup(l.source)] += 1;
  }

  const srcs = [...new Set(cur.map((l) => l.source))];
  const sources = srcs.map((s) => {
    const ls = cur.filter((l) => l.source === s);
    return {
      source: s, leads: ls.length,
      contacted: ls.filter((l) => l.status !== "new" && l.status !== "junk").length,
      visits: ls.filter((l) => VISIT.has(l.status)).length,
      booked: ls.filter((l) => l.status === "booked").length,
      junk: ls.filter((l) => l.status === "junk").length,
    };
  }).sort((a, b) => b.leads - a.leads);

  const sod = new Date(now); sod.setHours(0, 0, 0, 0);
  const hourAgo = now.getTime() - 3600e3;
  const overdue = scoped.filter((l) => open(l) && l.next_follow_up && new Date(l.next_follow_up) < now);
  const today = scoped.filter((l) => open(l) && l.next_follow_up && new Date(l.next_follow_up) >= now && new Date(l.next_follow_up) <= eod);
  const untouched = scoped.filter((l) => l.status === "new" && new Date(l.created_at).getTime() < hourAgo);
  const item = (l: L, kind: "overdue" | "today" | "untouched") => ({
    id: l.id, name: l.name || "Unknown", phone: l.phone, kind,
    at: kind === "untouched" ? l.created_at : l.next_follow_up!, project: l.project_id ? pname.get(l.project_id) ?? null : null,
  });
  const items = [
    ...overdue.sort((a, b) => a.next_follow_up!.localeCompare(b.next_follow_up!)).map((l) => item(l, "overdue")),
    ...untouched.sort((a, b) => a.created_at.localeCompare(b.created_at)).map((l) => item(l, "untouched")),
    ...today.sort((a, b) => a.next_follow_up!.localeCompare(b.next_follow_up!)).map((l) => item(l, "today")),
  ].slice(0, 6);

  const team = input.onlyUser ? [] : input.members.map((m) => {
    const ls = cur.filter((l) => l.assigned_to === m.user_id);
    const ids = new Set(ls.map((l) => l.id));
    const calls = input.activities.filter((a) => a.type === "call" && a.actor_id === m.user_id &&
      new Date(a.created_at) >= from && new Date(a.created_at) < to).length;
    return {
      user_id: m.user_id, name: m.name, leads: ls.length,
      contacted: ls.filter((l) => l.status !== "new" && l.status !== "junk").length,
      calls, visits: ls.filter((l) => VISIT.has(l.status)).length,
      booked: ls.filter((l) => l.status === "booked").length,
      first_contact_min: median(ls.filter((l) => ids.has(l.id)).map(ftMin).filter((x): x is number => x !== null)),
    };
  }).filter((t) => t.leads || t.calls).sort((a, b) => b.booked - a.booked || b.visits - a.visits || b.leads - a.leads);

  const quality = {
    hot: cur.filter((l) => l.ai_score === "hot").length,
    warm: cur.filter((l) => l.ai_score === "warm").length,
    cold: cur.filter((l) => l.ai_score === "cold").length,
    unscored: cur.filter((l) => !l.ai_score).length,
  };

  return {
    kpis: kpis(cur), prev: kpis(prv), funnel, projects, trend, trend_unit: unit, sources,
    attention: { overdue: overdue.length, due_today: today.length, untouched: untouched.length, items },
    team, quality,
  };
}

/** "4 min", "1 h 20 m", "2 d" */
export function fmtMinutes(m: number | null): string {
  if (m === null) return "—";
  if (m < 1) return "< 1 min";
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 60 * 24) { const h = Math.floor(m / 60), r = Math.round(m % 60); return r ? `${h} h ${r} m` : `${h} h`; }
  return `${Math.round(m / 1440)} d`;
}
