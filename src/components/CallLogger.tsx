import { useState, type ReactNode } from "react";
import type { Activity, Lead, LeadStatus } from "../lib/types";
import { CALL_OUTCOMES, type CallOutcome } from "../lib/followup";

interface Props {
  lead: Lead;
  activities: Activity[];
  /** Saves the call: activity text + lead changes. */
  onLog: (outcome: CallOutcome, patch: Partial<Lead>) => Promise<void>;
  /** Optional extra field (e.g. call notes) shown above the outcome buttons. */
  children?: ReactNode;
}

function toLocalInput(d: Date) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** One-tap call outcome: logs the call, moves the status and sets the next follow-up. */
export default function CallLogger({ lead, activities, onLog, children }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<CallOutcome | null>(null);
  const [when, setWhen] = useState("");
  const [done, setDone] = useState("");

  const calls = activities.filter((a) => a.type === "call");
  const unanswered = calls.filter((a) => a.meta?.outcome === "no_answer").length;

  function patchFor(o: CallOutcome, followAt: Date | null): Partial<Lead> {
    const patch: Partial<Lead> = {};
    const next = o.status?.(lead.status);
    if (next && next !== lead.status) patch.status = next as LeadStatus;
    if (o.followUp !== "ask") patch.next_follow_up = followAt ? followAt.toISOString() : null;
    else if (followAt) patch.next_follow_up = followAt.toISOString();
    return patch;
  }

  async function pick(o: CallOutcome) {
    setDone("");
    if (o.followUp === "ask") {
      const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(11, 0, 0, 0);
      setWhen(toLocalInput(d)); setAsking(o); return;
    }
    setBusy(o.key);
    await onLog(o, patchFor(o, o.followUp ? o.followUp() : null));
    setBusy(null);
    setDone(`Logged "${o.label}". ${o.hint}.`);
  }

  async function confirmAsk() {
    if (!asking || !when) return;
    setBusy(asking.key);
    await onLog(asking, patchFor(asking, new Date(when)));
    setBusy(null);
    setDone(`Logged "${asking.label}" for ${new Date(when).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}.`);
    setAsking(null);
  }

  return (
    <div className="call-log">
      <div className="call-log-head">
        <span className="section-label">How did the call go?</span>
        {calls.length > 0 && (
          <span className="muted small">{calls.length} call{calls.length === 1 ? "" : "s"} logged{unanswered ? ` · ${unanswered} not picked` : ""}</span>
        )}
      </div>
      {children}
      <div className="chips">
        {CALL_OUTCOMES.map((o) => (
          <button key={o.key} type="button" title={o.hint} disabled={!!busy}
            className={`chip ${o.tone ?? ""} ${asking?.key === o.key ? "on" : ""}`} onClick={() => pick(o)}>
            {busy === o.key ? "Saving…" : o.label}
          </button>
        ))}
      </div>
      {asking && (
        <div className="call-ask">
          <label className="small">Visit date & time
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <div className="row gap">
            <button type="button" className="btn small primary" disabled={!when || !!busy} onClick={confirmAsk}>Save visit</button>
            <button type="button" className="link small" onClick={() => setAsking(null)}>Cancel</button>
          </div>
        </div>
      )}
      {done && <div className="muted small call-done">✓ {done}</div>}
    </div>
  );
}
