import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";

interface Step {
  key: string;
  title: string;
  why: string;
  done: boolean;
  action?: { label: string; to?: string; onClick?: () => void };
}

const hideKey = (ws: string) => `ln-getting-started-hidden-${ws}`;

/**
 * Setup checklist shown to owners/admins on the Leads page until every step is done
 * (or they hide it). Each step's tick comes from real data, not from clicks.
 */
export default function GettingStarted({ onAddLead }: { onAddLead: () => void }) {
  const { current, members, isAdmin } = useSession();
  const wsId = current!.id;
  const [hidden, setHidden] = useState(() => localStorage.getItem(hideKey(wsId)) === "1");
  const [s, setS] = useState<null | { sources: number; leads: number; invites: number; projects: number; calls: number }>(null);
  const [alerts, setAlerts] = useState(() => "Notification" in window && Notification.permission === "granted");

  const load = useCallback(async () => {
    const c = (table: string, f?: (q: any) => any) => {
      let q = supabase.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", wsId);
      if (f) q = f(q);
      return q.then((r: { count: number | null }) => r.count ?? 0);
    };
    const [sources, leads, invites, projects, calls] = await Promise.all([
      c("integrations"), c("leads"), c("workspace_invites"), c("projects"), c("lead_activities", (q) => q.eq("type", "call")),
    ]);
    setS({ sources, leads, invites, projects, calls });
  }, [wsId]);

  useEffect(() => { if (isAdmin && !hidden) load(); }, [load, isAdmin, hidden]);
  useEffect(() => {
    if (!isAdmin || hidden) return;
    const ch = supabase.channel(`gs-${wsId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "leads", filter: `workspace_id=eq.${wsId}` }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [wsId, isAdmin, hidden, load]);

  if (!isAdmin || hidden || !s) return null;

  const steps: Step[] = [
    { key: "ws", title: "Create your workspace", why: "Your private space. Nobody outside your team can see these leads.", done: true },
    { key: "source", title: "Connect your first lead source", why: "Meta Lead Ads, Google Ads, your website or a property portal. Leads then arrive here by themselves, in seconds.",
      done: s.sources > 0, action: { label: "Connect a source", to: "/integrations" } },
    { key: "lead", title: "See your first lead", why: s.sources > 0
        ? "Open Lead sources and press \"Send test lead\" on your source, or wait for a real enquiry."
        : "Connect a source above, or add a lead by hand to try the CRM right now.",
      done: s.leads > 0, action: s.sources > 0 ? { label: "Send a test lead", to: "/integrations" } : { label: "Add a lead by hand", onClick: onAddLead } },
    { key: "project", title: "Add your projects", why: "Tag leads by project so each sales team sees its own, and reports split by project.",
      done: s.projects > 0, action: { label: "Add a project", to: "/settings" } },
    { key: "team", title: "Invite your sales team", why: "New leads are shared round-robin between agents. Each agent only sees the leads assigned to them.",
      done: members.length > 1 || s.invites > 0, action: { label: "Invite teammates", to: "/team" } },
    { key: "alerts", title: "Turn on new-lead alerts", why: "Get a pop-up the moment a lead arrives. Calling within 5 minutes wins far more site visits.",
      done: alerts, action: "Notification" in window ? { label: "Turn on alerts", onClick: async () => setAlerts((await Notification.requestPermission()) === "granted") } : undefined },
    { key: "call", title: "Log your first call", why: "Open a lead, call, then tap how it went. The next follow-up is set for you and shows under Follow-ups.",
      done: s.calls > 0, action: { label: "Open Follow-ups", to: "/followups" } },
  ];

  const doneCount = steps.filter((x) => x.done).length;
  const next = steps.find((x) => !x.done);
  const hide = () => { localStorage.setItem(hideKey(wsId), "1"); setHidden(true); };

  if (!next) {
    return (
      <section className="card gs gs-done">
        <div><b>🎉 You're all set up.</b> <span className="muted">Leads, team, alerts and follow-ups are ready to go.</span></div>
        <button className="link small" onClick={hide}>Hide</button>
      </section>
    );
  }

  return (
    <section className="card gs">
      <div className="gs-head">
        <div>
          <h3>Get started with Leadnest CRM</h3>
          <p className="muted small">{doneCount} of {steps.length} done · about 5 minutes in total</p>
        </div>
        <button className="link small" onClick={hide} title="You can bring this back from Settings">Hide</button>
      </div>
      <div className="gs-bar"><span style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
      <ol className="gs-steps">
        {steps.map((st) => (
          <li key={st.key} className={st.done ? "done" : st === next ? "next" : ""}>
            <span className="gs-tick" aria-hidden>{st.done ? "✓" : ""}</span>
            <div className="gs-text">
              <b>{st.title}</b>
              {st === next && <p className="muted small">{st.why}</p>}
            </div>
            {!st.done && st.action && (
              st.action.to
                ? <Link className={`btn small ${st === next ? "primary" : "ghost"}`} to={st.action.to}>{st.action.label}</Link>
                : <button className={`btn small ${st === next ? "primary" : "ghost"}`} onClick={st.action.onClick}>{st.action.label}</button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Lets Settings bring the checklist back. */
export const showGettingStarted = (wsId: string) => localStorage.removeItem(hideKey(wsId));
