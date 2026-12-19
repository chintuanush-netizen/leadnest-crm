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
  const [note, setNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    async function check() {
      if (document.visibilityState !== "visible") return;
      const p = takePendingCall();
      if (!p) return;
      const [{ data: l }, { data: a }] = await Promise.all([
        supabase.from("leads").select("*").eq("id", p.leadId).maybeSingle(),
        supabase.from("lead_activities").select("*").eq("lead_id", p.leadId).order("created_at", { ascending: false }).limit(50),
      ]);
      if (l) { setLead(l as Lead); setActs((a ?? []) as Activity[]); setNote(""); setErr(""); }
    }
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, []);

  if (!lead) return null;
  const close = () => {
    if (note.trim() && !confirm("You typed call notes that aren't saved yet. Close without saving them?")) return;
    setLead(null); setNote("");
  };

  async function onLog(o: CallOutcome, patch: Partial<Lead>) {
    setErr("");
    const { error } = await supabase.from("lead_activities").insert({
      lead_id: lead!.id, workspace_id: lead!.workspace_id, actor_id: session!.user.id, type: "call",
      body: note.trim() || null, meta: { outcome: o.key, next_follow_up: patch.next_follow_up ?? null },
    });
    if (error) { setErr(error.message); return; }
    setNote("");
    if (Object.keys(patch).length) await supabase.from("leads").update(patch).eq("id", lead!.id);
    pingFollowUps();
    setTimeout(() => setLead(null), 1200);
  }

  async function saveNoteOnly() {
    if (!note.trim()) return;
    setSavingNote(true); setErr("");
    const { error } = await supabase.from("lead_activities").insert({
      lead_id: lead!.id, workspace_id: lead!.workspace_id, actor_id: session!.user.id, type: "note", body: note.trim(),
    });
    setSavingNote(false);
    if (error) { setErr(error.message); return; }
    setNote(""); setLead(null);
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
        <CallLogger lead={lead} activities={acts} onLog={onLog}>
          <label className="call-notes">
            <span className="small muted">What did the client say? (optional)</span>
            <textarea rows={3} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Interested in 3 BHK, budget ₹1.2 Cr, wants site visit on Sunday" />
            <span className="small muted">Type your notes, then tap how the call went. Notes are saved to the lead's activity.</span>
          </label>
        </CallLogger>
        {err && <div className="notice error small">{err}</div>}
        <div className="row between">
          <button className="link small" onClick={close}>Skip, I'll log it later</button>
          {note.trim() && (
            <button className="btn small" disabled={savingNote} onClick={saveNoteOnly}>{savingNote ? "Saving…" : "Save note only"}</button>
          )}
        </div>
      </div>
    </div>
  );
}
