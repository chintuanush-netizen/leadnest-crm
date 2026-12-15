import { isApp } from "../lib/native";
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { contactLink } from "../lib/plan";
import type { Workspace } from "../lib/types";

type Row = { bucket: "action" | "ask" | "score"; used: number; lim: number };
const LABEL: Record<Row["bucket"], { title: string; hint: string }> = {
  action: { title: "WhatsApp drafts & note tidying", hint: "Each AI-written WhatsApp message or tidied note counts as 1" },
  ask: { title: "Ask AI questions", hint: "Each question in Ask AI counts as 1" },
  score: { title: "AI lead scoring", hint: "Each scoring run (up to 20 leads) counts as 1" },
};
const TIER: Record<string, string> = { starter: "Starter", pro: "Pro", business: "Business" };

/** This month's AI usage against the plan's allowance. */
export default function AiUsageCard({ ws }: { ws: Workspace & { ai_tier?: string } }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    supabase.rpc("ai_usage_status", { p_workspace: ws.id }).then(({ data }) => setRows((data ?? []) as Row[]));
  }, [ws.id]);
  if (!rows) return null;

  const resets = new Date(); resets.setMonth(resets.getMonth() + 1, 1);
  const anyHigh = rows.some((r) => r.bucket !== "score" && r.lim > 0 && r.used / r.lim >= 0.8);

  return (
    <section className="card">
      <h3>AI usage this month</h3>
      <p className="muted small">
        {ws.plan === "trial" ? "Free trial allowance" : `${TIER[ws.ai_tier ?? "pro"] ?? "Pro"} plan`} · resets on{" "}
        {resets.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}. When a limit is reached only that AI feature pauses; leads and everything else keep working.
      </p>
      {(["action", "ask", "score"] as const).map((b) => {
        const r = rows.find((x) => x.bucket === b) ?? { bucket: b, used: 0, lim: 0 };
        const pct = r.lim ? Math.min(100, Math.round((r.used / r.lim) * 100)) : 0;
        return (
          <div key={b} className="usage-row" title={LABEL[b].hint}>
            <div className="usage-top"><span>{LABEL[b].title}</span><span className="muted small">{r.used.toLocaleString("en-IN")} / {r.lim.toLocaleString("en-IN")}</span></div>
            <div className={`usage-bar ${pct >= 100 ? "full" : pct >= 80 ? "high" : ""}`}><span style={{ width: `${pct}%` }} /></div>
          </div>
        );
      })}
      {anyHigh && !isApp && (
        <a className="btn small" href={contactLink(ws, "top up AI or upgrade my plan")} target="_blank" rel="noreferrer">Top up or upgrade on WhatsApp</a>
      )}
    </section>
  );
}
