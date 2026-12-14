import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import type { Lead, Project } from "../lib/types";
import { memberName, SOURCES, statusInfo, waLink } from "../lib/format";
import { BUCKETS, bucketOf, CLOSED, dueLabel, pingFollowUps, type Bucket } from "../lib/followup";
import LeadDrawer from "../components/LeadDrawer";
import { AiTag } from "../components/AiPanels";

/** Everything with a follow-up date, grouped Overdue / Today / Tomorrow / Upcoming. */
export default function FollowUpsPage() {
  const { current, members, isAdmin, session } = useSession();
  const wsId = current!.id;
  const me = session!.user.id;

  const [leads, setLeads] = useState<Lead[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [who, setWho] = useState<string>(isAdmin ? "" : me); // "" = everyone
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    let q = supabase.from("leads").select("*").eq("workspace_id", wsId)
      .not("next_follow_up", "is", null)
      .not("status", "in", `(${CLOSED.join(",")})`)
      .order("next_follow_up", { ascending: true }).limit(500);
    if (who === "none") q = q.is("assigned_to", null);
    else if (who) q = q.eq("assigned_to", who);
    const { data } = await q;
    setLeads((data ?? []) as Lead[]);
    setLoading(false);
  }, [wsId, who]);

  useEffect(() => { setLoading(true); load(); }, [load]);
  useEffect(() => {
    supabase.from("projects").select("id, name, location").eq("workspace_id", wsId).order("name")
      .then(({ data }) => setProjects((data ?? []) as Project[]));
  }, [wsId]);

  // Live: any lead change in this workspace refreshes the list; the clock re-buckets every minute.
  useEffect(() => {
    const ch = supabase.channel(`followups-${wsId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "leads", filter: `workspace_id=eq.${wsId}` }, () => load())
      .subscribe();
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => { supabase.removeChannel(ch); clearInterval(t); };
  }, [wsId, load]);

  const groups = useMemo(() => {
    const g: Record<Bucket, Lead[]> = { overdue: [], today: [], tomorrow: [], later: [] };
    for (const l of leads) g[bucketOf(l.next_follow_up!)].push(l);
    return g;
  }, [leads, tick]);

  const memberById = useMemo(() => new Map(members.map((m) => [m.user_id, m])), [members]);
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const selectedLead = leads.find((l) => l.id === selected) ?? null;
  const dueNow = groups.overdue.length + groups.today.length;

  async function snooze(l: Lead, hours: number) {
    const next = new Date(Date.now() + hours * 3600_000).toISOString();
    setLeads((prev) => prev.map((x) => (x.id === l.id ? { ...x, next_follow_up: next } : x)));
    await supabase.from("leads").update({ next_follow_up: next }).eq("id", l.id);
    pingFollowUps();
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Follow-ups</h1>
          <p className="muted">
            {loading ? "Loading…" : dueNow
              ? <><b className="brand-text">{dueNow}</b> to call today{groups.overdue.length ? ` (${groups.overdue.length} overdue)` : ""}. Log each call from the lead to set the next one.</>
              : "You're all caught up for today."}
          </p>
        </div>
        {isAdmin && (
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Everyone</option>
            <option value={me}>Only mine</option>
            <option value="none">Unassigned</option>
            {members.filter((m) => m.user_id !== me).map((m) => <option key={m.user_id} value={m.user_id}>{memberName(m)}</option>)}
          </select>
        )}
      </header>

      {loading && <div className="empty"><div className="spinner" /></div>}
      {!loading && leads.length === 0 && (
        <div className="card empty">
          <h3>No follow-ups scheduled</h3>
          <p className="muted">Open a lead and tap a call outcome (like "Not picked" or "Interested"). The next follow-up is set automatically and shows up here.</p>
        </div>
      )}

      {!loading && BUCKETS.map((b) => groups[b.key].length > 0 && (
        <section key={b.key} className={`fu-group fu-${b.key}`}>
          <h3 className="fu-title">{b.label} <span className="muted">{groups[b.key].length}</span></h3>
          <div className="card flush">
            {groups[b.key].map((l) => {
              const st = statusInfo(l.status);
              return (
                <div key={l.id} className="fu-row">
                  <button className="fu-main" onClick={() => setSelected(l.id)}>
                    <span className="lead-name"><b>{l.name || "Unknown"}</b><AiTag score={l.ai_score} /></span>
                    <span className="muted small">
                      {l.phone || l.email} · {SOURCES[l.source] ?? l.source}
                      {l.project_id && projectName.get(l.project_id) ? ` · ${projectName.get(l.project_id)}` : ""}
                    </span>
                  </button>
                  <span className={`fu-due ${b.key}`}>{dueLabel(l.next_follow_up!)}</span>
                  <span><span className={`pill ${st.tone}`}>{st.label}</span></span>
                  <span className="small ellipsis fu-owner">{l.assigned_to ? memberName(memberById.get(l.assigned_to)) : <span className="muted">Unassigned</span>}</span>
                  <span className="fu-actions">
                    {l.phone && <a className="btn small primary" href={`tel:${l.phone}`} onClick={() => setSelected(l.id)}>Call</a>}
                    {l.phone && <a className="btn small whatsapp" href={waLink(l.phone)} target="_blank" rel="noreferrer">WhatsApp</a>}
                    {(b.key === "overdue" || b.key === "today") && (
                      <button className="btn small ghost" title="Push this follow-up 1 hour later" onClick={() => snooze(l, 1)}>+1h</button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {selectedLead && (
        <LeadDrawer
          lead={selectedLead}
          projects={projects}
          onClose={() => setSelected(null)}
          onChange={(u) => setLeads((prev) => prev.map((l) => (l.id === u.id ? u : l)))}
          onDelete={(id) => { setLeads((prev) => prev.filter((l) => l.id !== id)); setSelected(null); }}
        />
      )}
    </div>
  );
}
