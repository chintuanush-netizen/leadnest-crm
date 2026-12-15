// Scores new leads automatically (hot / warm / cold + one-line summary + next step).
// Called every few minutes by pg_cron with a secret header (the secret lives in the database vault);
// not callable by users.
// Uses the cheap model, counts against each workspace's monthly "score" allowance,
// and skips workspaces that are locked or turned auto-scoring off.
import { admin, json } from "../_shared/leads.ts";

const MODEL_QUICK = Deno.env.get("AI_MODEL_QUICK") ?? "claude-haiku-5-5";
const BATCH = 20;          // leads per AI call
const MAX_WORKSPACES = 25; // per run, so one run stays well under the time limit

const SOURCES: Record<string, string> = {
  meta: "Meta", google: "Google Ads", whatsapp: "WhatsApp", website: "Website", portal: "Portal", manual: "Manual", import: "Import",
};

const SCORE_RULES = `Score each real estate lead for an Indian builder's sales team:
- hot: clear buying intent now (budget fits, buying within ~3 months, asked for price/site visit/brochure, visit done or negotiating, actively replying)
- warm: genuine interest but slower or unclear (3-6+ months, no budget given, contacted but no commitment yet)
- cold: weak or bad (test/junk entries, wrong number, lost, no response, far-off timeline, budget far below the project)
summary: one short line (max 18 words) on who they are and what they want.
next_step: one concrete action for the salesperson (max 14 words), e.g. "Call before 7pm today and offer Saturday site visit".`;

const ist = (iso?: string | null) => iso
  ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";

// deno-lint-ignore no-explicit-any
function block(l: any, project?: string): string {
  const lines = [
    `### id: ${l.id}`,
    `Name: ${l.name ?? "Unknown"}`,
    l.city && `City: ${l.city}`,
    l.budget && `Budget: ${l.budget}`,
    `Source: ${SOURCES[l.source] ?? l.source}${l.source_detail ? ` (${l.source_detail})` : ""}`,
    project && `Project: ${project}`,
    `Status: ${l.status}`,
    `Received: ${ist(l.created_at)}`,
    l.duplicate_of && "Repeat enquiry: yes",
    l.message && `Their message: ${l.message}`,
  ];
  for (const [k, v] of Object.entries(l.extra ?? {})) {
    if (!k.startsWith("_") && v !== "" && v != null && typeof v !== "object") lines.push(`${k.replace(/[_-]+/g, " ")}: ${v}`);
  }
  return lines.filter(Boolean).join("\n");
}

Deno.serve(async (req) => {
  const given = req.headers.get("x-cron-secret") ?? "";
  const { data: okSecret } = await admin.rpc("check_cron_secret", { p_secret: given });
  if (!given || okSecret !== true) return json({ error: "Not allowed" }, 401);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ANTHROPIC_API_KEY missing" }, 503);

  // Unscored leads from the last 24 hours, newest first.
  const since = new Date(Date.now() - 864e5).toISOString();
  const { data: leads, error } = await admin.from("leads")
    .select("id, workspace_id, name, city, budget, source, source_detail, project_id, status, created_at, duplicate_of, message, extra")
    .is("ai_score", null).gte("created_at", since).not("status", "in", "(junk,lost)")
    .order("created_at", { ascending: false }).limit(2000);
  if (error) return json({ error: error.message }, 500);
  if (!leads?.length) return json({ scored: 0 });

  const byWs = new Map<string, typeof leads>();
  for (const l of leads) byWs.set(l.workspace_id, [...(byWs.get(l.workspace_id) ?? []), l]);

  const wsIds = [...byWs.keys()].slice(0, MAX_WORKSPACES);
  const { data: wss } = await admin.from("workspaces")
    .select("id, plan, trial_ends_at, paid_until, ai_autoscore").in("id", wsIds);
  const now = Date.now();
  const usable = (wss ?? []).filter((w) =>
    w.ai_autoscore !== false &&
    (w.plan === "active" ? !w.paid_until || Date.parse(w.paid_until) > now
      : w.plan === "trial" ? Date.parse(w.trial_ends_at) > now : false));

  const projIds = [...new Set(leads.map((l) => l.project_id).filter(Boolean))];
  const { data: projs } = projIds.length
    ? await admin.from("projects").select("id, name").in("id", projIds) : { data: [] };
  const projName = new Map((projs ?? []).map((p) => [p.id, p.name]));

  let scored = 0;
  const report: Record<string, string> = {};
  for (const w of usable) {
    const batch = byWs.get(w.id)!.slice(0, BATCH);
    const { data: meter } = await admin.rpc("ai_consume", { p_workspace: w.id, p_bucket: "score" });
    if (!meter?.ok) { report[w.id] = "limit reached"; continue; }

    const prompt = `${SCORE_RULES}\n\nNow: ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.\n\nLeads:\n\n${
      batch.map((l) => block(l, projName.get(l.project_id))).join("\n\n")
    }\n\nReturn only a JSON array with one object per lead: {"id": string, "score": "hot"|"warm"|"cold", "summary": string, "next_step": string}.`;

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL_QUICK, max_tokens: 2500,
        system: "You are the assistant inside Leadnest CRM, a lead inbox used by real estate builders, developers and channel partners in India. Be concise, practical and accurate. Never invent facts that are not in the data you are given.",
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) {
      await admin.rpc("ai_refund", { p_workspace: w.id, p_bucket: "score" });
      report[w.id] = `AI error ${r.status}`;
      continue;
    }
    const text = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
    let arr: { id: string; score: string; summary?: string; next_step?: string }[] = [];
    try { arr = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)); } catch { /* bad JSON: try next run */ }
    const ids = new Set(batch.map((l) => l.id));
    const at = new Date().toISOString();
    for (const s of arr) {
      if (!s || !ids.has(String(s.id)) || !["hot", "warm", "cold"].includes(s.score)) continue;
      const { error: upErr } = await admin.from("leads").update({
        ai_score: s.score, ai_summary: String(s.summary ?? "").slice(0, 300),
        ai_next_step: String(s.next_step ?? "").slice(0, 200), ai_scored_at: at,
      }).eq("id", s.id).is("ai_score", null);
      if (!upErr) scored++;
    }
    report[w.id] = `${arr.length} scored`;
  }
  return json({ scored, workspaces: report });
});
