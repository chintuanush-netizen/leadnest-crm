// AI endpoint: lead scoring, WhatsApp drafts, notes cleanup and "Ask your leads".
// The browser builds the prompt from data the signed-in user can already see
// (row-level security applies to those reads); this function checks the caller
// belongs to the workspace, meters monthly usage and forwards the prompt to Claude.
//
// Secrets: ANTHROPIC_API_KEY (required), AI_MODEL, AI_MODEL_QUICK (optional)
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, json } from "../_shared/leads.ts";

const MODEL = Deno.env.get("AI_MODEL") ?? "claude-sonnet-5-5";
const MODEL_QUICK = Deno.env.get("AI_MODEL_QUICK") ?? "claude-haiku-5-5";
const MAX_INPUT_CHARS = 200_000;

type Turn = { role: "user" | "assistant"; content: string };
type Kind = "score" | "tidy" | "whatsapp" | "ask";

// Which model and which monthly allowance each feature uses.
const KINDS: Record<Kind, { model: string; bucket: "score" | "action" | "ask"; maxTokens: number }> = {
  score: { model: MODEL_QUICK, bucket: "score", maxTokens: 2500 },
  tidy: { model: MODEL_QUICK, bucket: "action", maxTokens: 600 },
  whatsapp: { model: MODEL, bucket: "action", maxTokens: 700 },
  ask: { model: MODEL, bucket: "ask", maxTokens: 1500 },
};

const LIMIT_MSG: Record<string, string> = {
  action: "Monthly AI limit reached for WhatsApp drafts and note tidying. Top up or upgrade your plan to continue. Everything else keeps working.",
  ask: "Monthly Ask AI limit reached. Top up or upgrade your plan to continue. Everything else keeps working.",
  score: "Monthly AI scoring limit reached. It resets on the 1st.",
};

const SYSTEM = "You are the assistant inside Leadnest CRM, a lead inbox used by real estate builders, developers and channel partners in India. Be concise, practical and accurate. Never invent leads, numbers or facts that are not in the data you are given.";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "AI is not set up yet: add the ANTHROPIC_API_KEY secret." }, 503);

  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);

  const body = await req.json().catch(() => ({}));
  const { workspace_id, input, tier, context } = body as {
    workspace_id?: string; input?: string | Turn[]; tier?: string; kind?: string; context?: string;
  };
  if (!workspace_id || !input) return json({ error: "workspace_id and input are required" }, 400);
  // Older app versions send only `tier`: treat quick calls as scoring, the rest as WhatsApp-class actions.
  const kind: Kind = (body.kind in KINDS ? body.kind : tier === "quick" ? "score" : "whatsapp") as Kind;
  const cfg = KINDS[kind];

  const { data: member } = await admin.from("workspace_members").select("role")
    .eq("workspace_id", workspace_id).eq("user_id", user.id).maybeSingle();
  if (!member) return json({ error: "Not a member of this workspace" }, 403);

  const messages: Turn[] = typeof input === "string" ? [{ role: "user", content: input }] : input;
  const size = messages.reduce((n, m) => n + String(m.content ?? "").length, 0) + String(context ?? "").length;
  if (!messages.length || size > MAX_INPUT_CHARS) return json({ error: "Request is empty or too large" }, 413);

  // Meter first: one unit per request, refunded if Claude fails.
  const { data: meter, error: meterErr } = await admin.rpc("ai_consume", { p_workspace: workspace_id, p_bucket: cfg.bucket });
  if (meterErr) return json({ error: "Could not check AI usage. Try again." }, 500);
  if (!meter?.ok) return json({ error: LIMIT_MSG[cfg.bucket], code: "limit", used: meter?.used, limit: meter?.limit }, 429);

  // Ask AI: the leads table goes in a cached block, so follow-up questions in the same chat cost ~90% less.
  const apiMessages = messages.map((m, i) =>
    i === 0 && context
      ? { role: m.role, content: [
          { type: "text", text: context, cache_control: { type: "ephemeral" } },
          { type: "text", text: m.content },
        ] }
      : m);

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: cfg.model, max_tokens: cfg.maxTokens, system: SYSTEM, messages: apiMessages }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) {
    await admin.rpc("ai_refund", { p_workspace: workspace_id, p_bucket: cfg.bucket });
    return json({ error: out?.error?.message ?? `AI request failed (${r.status})` }, 502);
  }
  const text = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  return json({ text, usage: { bucket: cfg.bucket, used: meter.used, limit: meter.limit } });
});
