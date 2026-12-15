import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { CLOSED, endOfToday } from "../lib/followup";
import type { Lead } from "../lib/types";

/**
 * Keeps the "Follow-ups" badge count fresh and pops a reminder (browser notification
 * + in-app toast) when one of *my* follow-ups comes due while the CRM is open.
 */
export function useFollowUpCount(wsId: string | undefined, userId: string | undefined, isAdmin: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!wsId || !userId) return;
    let alive = true;
    const run = async () => {
      let q = supabase.from("leads").select("id", { count: "exact", head: true })
        .eq("workspace_id", wsId).not("next_follow_up", "is", null)
        .lte("next_follow_up", endOfToday().toISOString())
        .not("status", "in", `(${CLOSED.join(",")})`);
      // Admins see their own due list in the badge; the page shows everyone.
      if (isAdmin) q = q.eq("assigned_to", userId);
      const { count: c } = await q;
      if (alive) setCount(c ?? 0);
    };
    run();
    const t = setInterval(run, 60_000);
    window.addEventListener("followups-changed", run);
    return () => { alive = false; clearInterval(t); window.removeEventListener("followups-changed", run); };
  }, [wsId, userId, isAdmin]);
  return count;
}

export default function FollowUpWatcher({ wsId, userId }: { wsId?: string; userId?: string }) {
  const [toasts, setToasts] = useState<Lead[]>([]);
  const since = useRef(new Date().toISOString());
  const seen = useRef<Set<string>>(new Set(JSON.parse(sessionStorage.getItem("ln-fu-seen") || "[]")));
  const navigate = useNavigate();

  useEffect(() => {
    if (!wsId || !userId) return;
    const check = async () => {
      const now = new Date().toISOString();
      const { data } = await supabase.from("leads").select("*")
        .eq("workspace_id", wsId).eq("assigned_to", userId)
        .gt("next_follow_up", since.current).lte("next_follow_up", now)
        .not("status", "in", `(${CLOSED.join(",")})`).limit(10);
      since.current = now;
      const fresh = ((data ?? []) as Lead[]).filter((l) => !seen.current.has(l.id + l.next_follow_up));
      if (!fresh.length) return;
      fresh.forEach((l) => seen.current.add(l.id + l.next_follow_up));
      sessionStorage.setItem("ln-fu-seen", JSON.stringify([...seen.current].slice(-200)));
      setToasts((prev) => [...fresh, ...prev].slice(0, 3));
      window.dispatchEvent(new Event("followups-changed"));
      if ("Notification" in window && Notification.permission === "granted") {
        for (const l of fresh) {
          try {
            const n = new Notification(`Follow-up due: ${l.name || l.phone || "Lead"}`, { body: l.phone ?? "Open Leadnest CRM to call", tag: l.id });
            n.onclick = () => { window.focus(); navigate("/followups"); };
          } catch { /* constructor blocked on some mobiles */ }
        }
      }
    };
    const t = setInterval(check, 30_000);
    return () => clearInterval(t);
  }, [wsId, userId, navigate]);

  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status">
      {toasts.map((l) => (
        <div key={l.id + l.next_follow_up} className="toast">
          <div>
            <b>Follow-up due</b>
            <div className="small">{l.name || "Unknown"}{l.phone ? ` · ${l.phone}` : ""}</div>
          </div>
          <div className="row gap">
            {l.phone && <a className="btn small primary" href={`tel:${l.phone}`} data-lead={l.id}>Call</a>}
            <button className="btn small ghost" onClick={() => { navigate("/followups"); setToasts((p) => p.filter((x) => x !== l)); }}>Open</button>
            <button className="icon-btn" aria-label="Dismiss" onClick={() => setToasts((p) => p.filter((x) => x !== l))}>✕</button>
          </div>
        </div>
      ))}
    </div>
  );
}
