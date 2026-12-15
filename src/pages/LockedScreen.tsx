import { isApp } from "../lib/native";
import { signOut } from "../lib/signout";
import { useSession } from "../context/Session";
import { supabase } from "../lib/supabase";
import { contactLink, planState } from "../lib/plan";
import { Logo } from "../components/Layout";
import { useState } from "react";
import PlanPicker from "../components/PlanPicker";

/** Shown instead of the app when a workspace's trial or plan has ended. Leads keep arriving meanwhile. */
export default function LockedScreen() {
  const { current, workspaces, setCurrent, isAdmin, refresh } = useSession();
  // "Choose a plan" link in reminder emails: /settings?plans=1 opens the plans straight away (website only)
  const [picking, setPicking] = useState(() => !isApp && new URLSearchParams(location.search).get("plans") === "1");
  const ws = current!;
  const st = planState(ws);
  const paused = ws.plan === "suspended";
  return (
    <div className="center-screen">
      <div className="card narrow locked">
        <Logo />
        <h2>{paused ? "This account is paused" : st.label}</h2>
        <p className="muted">
          {paused
            ? `${ws.name} has been paused. Contact Leadnest to turn it back on.`
            : `Your access to ${ws.name} has ended. ${isApp ? "" : isAdmin ? "Choose a plan to continue. It takes a minute with UPI or card." : "Ask your account owner to renew the plan."}`}
        </p>
        <div className="notice ok small">Your leads are safe. Every source keeps collecting new enquiries while you renew.</div>
        {isAdmin && !paused && !isApp && <button className="btn primary block" onClick={() => setPicking(true)}>Choose a plan</button>}
        {isAdmin && (paused || !isApp) && <a className={`btn block ${paused ? "primary" : "ghost"}`} href={contactLink(ws, paused ? "turn my account back on" : "renew my plan")} target="_blank" rel="noreferrer">{paused ? "Contact Leadnest on WhatsApp" : "Talk to us on WhatsApp"}</a>}
        {workspaces.length > 1 && (
          <label>Switch workspace
            <select value={ws.id} onChange={(e) => setCurrent(e.target.value)}>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        )}
        <button className="btn ghost block" onClick={() => signOut()}>Sign out</button>
        {picking && <PlanPicker onClose={() => setPicking(false)} onPaid={() => refresh()} />}
      </div>
    </div>
  );
}
