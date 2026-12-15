import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import { takePendingCall } from "../lib/native";
import { pingFollowUps, type CallOutcome } from "../lib/followup";
import type { Activity, Lead } from "../lib/types";
import CallLogger from "./CallLogger";

/** When someone returns from a call they started in the CRM, ask how it went. */
export default function CallReturnPrompt() {
  const { session } = useSession();
  const [lead, setLead] = useState<Lead | null>(null);
  const [acts, setActs] = useState<Activity[]>([]);

  useEffect(() => {
    async function check() {
      if (document.visibilityState !== "visible") return;
      const p = takePendingCall();
      if (!p) return;
      const [{ data: l }, { data: a }] = await Promise.all([
        supabase.from("leads").select("*").eq("id", p.leadId).maybeSingle(),
        supabase.from("lead_activities").select("*").eq("lead_id", p.leadId).order("created_at", { ascending: false }).limit(50),
      ]);
      if (l) { setLead(l as Lead); setActs((a ?? []) as Activity[]); }
    }
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, []);

  if (!lead) return null;
  const close = () => setLead(null);

  async function onLog(o: CallOutcome, patch: Partial<Lead>) {
    await supabase.from("lead_activities").insert({
      lead_id: lead!.id, workspace_id: lead!.workspace_id, actor_id: session!.user.id, type: "call",
      body: null, meta: { outcome: o.key, next_follow_up: patch.next_follow_up ?? null },
    });
    if (Object.keys(patch).length) await supabase.from("leads").update(patch).eq("id", lead!.id);
    pingFollowUps();
    setTimeout(close, 1200);
  }

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal card call-return" onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <div>
            <h3 style={{ margin: 0 }}>Call with {lead.name || lead.phone}</h3>
            <p className="muted small" style={{ margin: "2px 0 0" }}>{lead.phone}</p>
          </div>
          <button className="icon-btn" onClick={close} aria-label="Close">✕</button>
        </div>
        <CallLogger lead={lead} activities={acts} onLog={onLog} />
        <button className="link small" onClick={close}>Skip, I'll log it later</button>
      </div>
    </div>
  );
}
