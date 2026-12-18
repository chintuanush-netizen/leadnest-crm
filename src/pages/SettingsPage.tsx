import { isApp } from "../lib/native";
import { signOut } from "../lib/signout";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import type { Project } from "../lib/types";
import { showGettingStarted } from "../components/GettingStarted";
import AiUsageCard from "../components/AiUsageCard";
import PlanPicker, { billing, PLANS } from "../components/PlanPicker";
import ThemeSwitch from "../components/ThemeSwitch";
import DeleteAccountCard from "../components/DeleteAccountCard";
import NotificationsCard from "../components/NotificationsCard";
import WhatsAppAlertsCard from "../components/WhatsAppAlertsCard";
import { contactLink, planState } from "../lib/plan";
import MobileNumberCard from "../components/MobileNumberCard";
import { accountLabel, PHONE_LOGIN } from "../lib/phone";

export default function SettingsPage() {
  const { current, isAdmin, refresh, session } = useSession();
  const ws = current!;
  const [name, setName] = useState(ws.name);
  const [projects, setProjects] = useState<Project[]>([]);
  const [pName, setPName] = useState("");
  const [pLoc, setPLoc] = useState("");
  const [msg, setMsg] = useState("");
  const [myName, setMyName] = useState("");
  const resetMode = new URLSearchParams(window.location.search).has("reset");
  const [pw, setPw] = useState("");
  const [pwMsg, setPwMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(resetMode ? { kind: "ok", text: "Choose a new password for your account." } : null);

  const loadProjects = useCallback(async () => {
    const { data } = await supabase.from("projects").select("id, name, location").eq("workspace_id", ws.id).order("name");
    setProjects((data ?? []) as Project[]);
  }, [ws.id]);
  useEffect(() => { loadProjects(); setName(ws.name); }, [loadProjects, ws.name]);
  useEffect(() => {
    supabase.from("profiles").select("full_name").eq("id", session!.user.id).single()
      .then(({ data }) => setMyName(data?.full_name ?? ""));
  }, [session]);

  function flash(t: string) { setMsg(t); setTimeout(() => setMsg(""), 2000); }

  async function saveWorkspace(e: FormEvent) {
    e.preventDefault();
    await supabase.from("workspaces").update({ name }).eq("id", ws.id);
    await refresh(); flash("Saved");
  }
  async function toggleAuto() {
    await supabase.from("workspaces").update({ auto_assign: !ws.auto_assign }).eq("id", ws.id);
    await refresh();
  }
  async function toggleAutoScore() {
    await supabase.from("workspaces").update({ ai_autoscore: ws.ai_autoscore === false }).eq("id", ws.id);
    await refresh();
  }
  async function addProject(e: FormEvent) {
    e.preventDefault();
    if (!pName.trim()) return;
    await supabase.from("projects").insert({ workspace_id: ws.id, name: pName.trim(), location: pLoc.trim() || null });
    setPName(""); setPLoc(""); loadProjects();
  }
  async function removeProject(id: string) {
    if (!confirm("Delete this project? Leads keep their data but lose the project tag.")) return;
    await supabase.from("projects").delete().eq("id", id);
    loadProjects();
  }
  async function saveMyName(e: FormEvent) {
    e.preventDefault();
    await supabase.from("profiles").update({ full_name: myName }).eq("id", session!.user.id);
    flash("Saved");
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setPwMsg({ kind: "error", text: "Use at least 8 characters." });
    const { error } = await supabase.auth.updateUser({ password: pw });
    setPw("");
    setPwMsg(error ? { kind: "error", text: error.message } : { kind: "ok", text: "Password updated." });
  }
  const plan = planState(ws);
  // "Choose a plan" link in reminder emails: /settings?plans=1 opens the plans straight away (website only)
  const [picking, setPicking] = useState(() => !isApp && new URLSearchParams(location.search).get("plans") === "1");
  const [usage, setUsage] = useState<{ seats_used: number; seats_limit: number; sources_used: number; sources_limit: number } | null>(null);
  useEffect(() => {
    supabase.rpc("plan_usage", { p_workspace: ws.id }).then(({ data }) => setUsage((data as any)?.[0] ?? null));
  }, [ws.id, ws.plan, ws.ai_tier]);
  async function cancelRenewal() {
    if (!confirm("Turn off auto-renew? Your plan stays active until the end of the period you've paid for.")) return;
    try { await billing({ action: "cancel", workspace_id: ws.id }); await refresh(); flash("Auto-renew turned off"); }
    catch (e) { alert(e instanceof Error ? e.message : "Could not cancel"); }
  }

  async function cancelChange() {
    if (!confirm("Cancel the plan change? Nothing is charged, and your current plan stays until its end date (it won't renew).")) return;
    try { const r = await billing<{ message: string }>({ action: "cancel_change", workspace_id: ws.id }); await refresh(); flash(r.message); }
    catch (e) { alert(e instanceof Error ? e.message : "Could not cancel the change"); }
  }

  return (
    <div className="page narrow-page">
      <header className="page-head"><h1>Settings</h1>{msg && <span className="pill green">{msg}</span>}</header>

      <form className="card" onSubmit={saveMyName}>
        <h3>Your profile</h3>
        <div className="row gap">
          <input className="grow" value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="Your name" />
          <button className="btn">Save</button>
        </div>
      </form>

      <NotificationsCard />
      <WhatsAppAlertsCard />

      <section className="card">
        <h3>Appearance</h3>
        <p className="muted small">Day, Night, or Auto to follow your phone or computer. Saved on this device.</p>
        <ThemeSwitch />
      </section>

      <form className="card" onSubmit={changePassword}>
        <h3>Password</h3>
        <div className="row gap">
          <input className="grow" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="New password (8+ characters)" autoComplete="new-password" autoFocus={resetMode} />
          <button className="btn">Update</button>
        </div>
        {pwMsg && <div className={`notice ${pwMsg.kind} small`}>{pwMsg.text}</div>}
      </form>

      {isAdmin && (
        <>
          <form className="card" onSubmit={saveWorkspace}>
            <h3>Workspace</h3>
            <div className="row gap">
              <input className="grow" value={name} onChange={(e) => setName(e.target.value)} required />
              <button className="btn">Save</button>
            </div>
            <label className="switch-row">
              <input type="checkbox" checked={ws.auto_assign} onChange={toggleAuto} />
              <span><b>Auto-assign new leads</b><br /><span className="muted small">Round-robin between sales agents. Repeat enquiries go back to the same agent.</span></span>
            </label>
            <label className="switch-row">
              <input type="checkbox" checked={ws.ai_autoscore !== false} onChange={toggleAutoScore} />
              <span><b>AI-score new leads automatically</b><br /><span className="muted small">Every new lead gets Hot / Warm / Cold, a one-line summary and a next step within about 5 minutes.</span></span>
            </label>
            <button type="button" className="link small" onClick={() => { showGettingStarted(ws.id); flash("Setup checklist is back on the Overview page"); }}>Show the setup checklist again</button>
          </form>

          <section className="card">
            <h3>Projects</h3>
            <p className="muted small">Tag leads by project so each sales team sees the right enquiries. Sources can tag leads automatically, and website forms can send a <code>project</code> field.</p>
            {projects.map((p) => (
              <div key={p.id} className="member-row">
                <div className="grow"><b>{p.name}</b>{p.location && <div className="muted small">{p.location}</div>}</div>
                <button className="link danger small" onClick={() => removeProject(p.id)}>Delete</button>
              </div>
            ))}
            <form className="row gap wrap" onSubmit={addProject}>
              <input className="grow" placeholder="Project name" value={pName} onChange={(e) => setPName(e.target.value)} />
              <input className="grow" placeholder="Location (optional)" value={pLoc} onChange={(e) => setPLoc(e.target.value)} />
              <button className="btn">Add project</button>
            </form>
          </section>

          <AiUsageCard ws={ws} />

          <section className="card">
            <h3>Plan</h3>
            <p className="muted">
              {ws.plan === "trial"
                ? `${plan.label}. Your trial ends on ${new Date(ws.trial_ends_at).toLocaleDateString("en-IN", { dateStyle: "medium" })}.`
                : ws.plan === "active"
                  ? <>{PLANS.find((p) => p.tier === ws.ai_tier)?.name ?? "Pro"} plan{ws.billing_cycle ? ` · ${ws.billing_cycle}` : ""}. {
                      ws.paid_until ? (ws.sub_status === "cancelling" || ws.sub_status === "cancelled"
                        ? `Ends on ${new Date(ws.paid_until).toLocaleDateString("en-IN", { dateStyle: "medium" })} (auto-renew is off).`
                        : `${ws.rzp_subscription_id ? "Renews" : "Paid until"} ${new Date(ws.paid_until).toLocaleDateString("en-IN", { dateStyle: "medium" })}.`) : ""}</>
                  : plan.label + "."}
            </p>
            {ws.plan === "active" && ws.pending_plan && (
              <p className="notice small">
                Next: <b>{PLANS.find((p) => p.tier === ws.pending_plan!.tier)?.name} ({ws.pending_plan.cycle})</b> from {new Date(ws.pending_plan.starts_at).toLocaleDateString("en-IN", { dateStyle: "medium" })},
                {" "}₹{(ws.pending_plan.amount / 100).toLocaleString("en-IN")}/{ws.pending_plan.cycle === "yearly" ? "year" : "month"}, renews automatically.
                {!isApp && <> <button className="link small" onClick={cancelChange}>Cancel this change</button></>}
              </p>
            )}
            {usage && (
              <p className="muted small">Team: {usage.seats_used} / {usage.seats_limit} members · Lead sources: {usage.sources_used} / {usage.sources_limit >= 1000 ? "unlimited" : usage.sources_limit}</p>
            )}
            {!isApp && <div className="row gap wrap">
              <button className="btn primary" onClick={() => setPicking(true)}>{ws.plan === "active" ? "Change plan" : "Choose a plan"}</button>
              {ws.rzp_subscription_id && !ws.pending_plan && ws.sub_status !== "cancelling" && ws.sub_status !== "cancelled" && (
                <button className="link small" onClick={cancelRenewal}>Turn off auto-renew</button>
              )}
              <a className="link small" href={contactLink(ws, "ask about my plan")}>Questions? Email us</a>
            </div>}
          </section>
        </>
      )}
      {PHONE_LOGIN && <MobileNumberCard />}

      <section className="card signout-card">
        <span className="muted small">Signed in as <b>{accountLabel(session)}</b></span>
        <button className="btn ghost" onClick={() => signOut()}>Sign out</button>
      </section>
      <DeleteAccountCard />
      {picking && <PlanPicker onClose={() => setPicking(false)} onPaid={() => refresh()} />}
    </div>
  );
}
