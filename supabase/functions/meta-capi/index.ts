// Sends lead results back to Meta (Conversions API for CRM → "Conversion leads" optimisation).
//  • From the database trigger (x-cron-secret): { lead_id, stage }  → sends that one event
//  • From the app (signed-in owner/admin):
//      { action: "save", workspace_id, dataset_id, access_token?, stages?, test_event_code? }
//      { action: "set_enabled", workspace_id, enabled }
//      { action: "disconnect", workspace_id }
//      { action: "backfill", workspace_id }   → current stage of Meta leads that changed in the last 7 days
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, GRAPH, json } from "../_shared/leads.ts";

export const EVENT_NAMES: Record<string, string> = {
  lead: "Lead",
  contacted: "Contacted",
  qualified: "Qualified",
  site_visit_scheduled: "Site Visit Scheduled",
  site_visit_done: "Site Visit Done",
  negotiation: "Negotiation",
  booked: "Booked",
};
const ALLOWED = Object.keys(EVENT_NAMES);

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

interface Lead { id: string; workspace_id: string; external_id: string | null; phone: string | null; email: string | null; source: string; status: string }

/** The JSON Meta expects. lead_id is a 64-bit number, written into the JSON as raw digits so it never loses precision. */
export async function buildEvent(lead: Lead, stage: string, testCode?: string | null): Promise<string> {
  const user: Record<string, unknown> = { lead_id: "__LEAD_ID__" };
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 10) user.ph = [await sha256(digits.length === 10 ? "91" + digits : digits)];
  if (lead.email?.includes("@")) user.em = [await sha256(lead.email.trim().toLowerCase())];
  const body: Record<string, unknown> = {
    data: [{
      event_name: EVENT_NAMES[stage],
      event_time: Math.floor(Date.now() / 1000),
      event_id: `${lead.id}:${stage}`,
      action_source: "system_generated",
      user_data: user,
      custom_data: { event_source: "crm", lead_event_source: "Leadnest CRM" },
    }],
  };
  if (testCode) body.test_event_code = testCode;
  return JSON.stringify(body).replace('"__LEAD_ID__"', String(lead.external_id).replace(/\D/g, ""));
}

async function sendOne(lead: Lead, stage: string): Promise<{ ok: boolean; error?: string }> {
  if (!EVENT_NAMES[stage]) return { ok: false, error: "Stage not sent to Meta" };
  if (lead.source !== "meta" || !/^\d+$/.test(lead.external_id ?? "")) return { ok: false, error: "Not a Meta lead" };
  const [{ data: cfg }, { data: sec }] = await Promise.all([
    admin.from("meta_capi").select("dataset_id, enabled, stages, test_event_code").eq("workspace_id", lead.workspace_id).maybeSingle(),
    admin.from("meta_capi_secrets").select("access_token").eq("workspace_id", lead.workspace_id).maybeSingle(),
  ]);
  if (!cfg?.enabled || !sec?.access_token || !(cfg.stages as string[]).includes(stage)) return { ok: false, error: "Not connected" };

  const { data: done } = await admin.from("capi_events").select("ok").eq("lead_id", lead.id).eq("stage", stage).maybeSingle();
  if (done?.ok) return { ok: true };

  let ok = false, response = "";
  try {
    const r = await fetch(`${GRAPH}/${cfg.dataset_id}/events?access_token=${encodeURIComponent(sec.access_token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: await buildEvent(lead, stage, cfg.test_event_code),
    });
    const j = await r.json().catch(() => ({}));
    ok = r.ok && !j.error && (j.events_received ?? 0) >= 1;
    response = ok ? `received ${j.events_received}` : (j.error?.error_user_msg || j.error?.message || `HTTP ${r.status}`);
  } catch (e) {
    response = e instanceof Error ? e.message : String(e);
  }
  await admin.from("capi_events").upsert({
    workspace_id: lead.workspace_id, lead_id: lead.id, stage, event_name: EVENT_NAMES[stage], ok, response: response.slice(0, 500), sent_at: new Date().toISOString(),
  }, { onConflict: "lead_id,stage" });
  await admin.from("meta_capi").update(ok ? { last_sent_at: new Date().toISOString(), last_error: null } : { last_error: response.slice(0, 300) })
    .eq("workspace_id", lead.workspace_id);
  return ok ? { ok } : { ok, error: response };
}

const LEAD_COLS = "id, workspace_id, external_id, phone, email, source, status";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const body = await req.json().catch(() => ({}));

  // ---- from the database trigger ----
  const cron = req.headers.get("x-cron-secret");
  if (cron) {
    const { data: okSecret } = await admin.rpc("check_cron_secret", { p_secret: cron });
    if (!okSecret) return json({ error: "Not allowed" }, 401);
    const { data: lead } = await admin.from("leads").select(LEAD_COLS).eq("id", body.lead_id).maybeSingle();
    if (!lead) return json({ ok: false, error: "Lead not found" });
    return json(await sendOne(lead as Lead, String(body.stage)));
  }

  // ---- from the app ----
  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);
  const ws = String(body.workspace_id ?? "");
  const { data: member } = await admin.from("workspace_members").select("role").eq("workspace_id", ws).eq("user_id", user.id).maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) return json({ error: "Only the owner or an admin can change this" }, 403);

  if (body.action === "save") {
    const dataset = String(body.dataset_id ?? "").trim();
    if (!/^\d{5,25}$/.test(dataset)) return json({ error: "The Dataset ID is a long number from Meta Events Manager" }, 400);
    const stages = Array.isArray(body.stages) ? body.stages.filter((s: string) => ALLOWED.includes(s)) : undefined;
    const testCode = body.test_event_code ? String(body.test_event_code).trim().slice(0, 40) : null;
    let token = body.access_token ? String(body.access_token).trim() : "";
    if (!token) {
      const { data: sec } = await admin.from("meta_capi_secrets").select("access_token").eq("workspace_id", ws).maybeSingle();
      token = sec?.access_token ?? "";
    }
    if (!token) return json({ error: "Paste the access token from Events Manager" }, 400);
    // Check the token can reach this dataset
    const r = await fetch(`${GRAPH}/${dataset}?fields=id,name&access_token=${encodeURIComponent(token)}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) {
      return json({ error: `Meta didn't accept this Dataset ID and token: ${j.error?.error_user_msg || j.error?.message || r.status}` }, 400);
    }
    await admin.from("meta_capi_secrets").upsert({ workspace_id: ws, access_token: token });
    await admin.from("meta_capi").upsert({
      workspace_id: ws, dataset_id: dataset, enabled: true, test_event_code: testCode, connected_by: user.id,
      last_error: null, updated_at: new Date().toISOString(), ...(stages?.length ? { stages } : {}),
    });
    return json({ ok: true, dataset_name: j.name ?? null });
  }

  if (body.action === "set_enabled") {
    await admin.from("meta_capi").update({ enabled: !!body.enabled, updated_at: new Date().toISOString() }).eq("workspace_id", ws);
    return json({ ok: true });
  }

  if (body.action === "disconnect") {
    await admin.from("meta_capi_secrets").delete().eq("workspace_id", ws);
    await admin.from("meta_capi").delete().eq("workspace_id", ws);
    return json({ ok: true });
  }

  if (body.action === "backfill") {
    const { data: cfg } = await admin.from("meta_capi").select("stages, enabled").eq("workspace_id", ws).maybeSingle();
    if (!cfg?.enabled) return json({ error: "Connect Meta first" }, 400);
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    const { data: leads } = await admin.from("leads").select(LEAD_COLS).eq("workspace_id", ws).eq("source", "meta")
      .gte("updated_at", since).in("status", (cfg.stages as string[]).filter((s) => s !== "lead")).limit(500);
    let sent = 0, failed = 0, firstError = "";
    for (const l of leads ?? []) {
      const res = await sendOne(l as Lead, (l as Lead).status);
      if (res.ok) sent++; else { failed++; firstError ||= res.error ?? ""; }
    }
    return json({ ok: true, sent, failed, error: firstError || undefined });
  }

  return json({ error: "Unknown action" }, 400);
});
