// WhatsApp lead alert from the shared "Leadnest CRM" number to each person's own WhatsApp number.
// Called only by the database (notify_push -> x-cron-secret) when a lead arrives or is assigned.
//
// Who gets it: whatsapp_alert_recipients(lead) = the assigned person, else the workspace owners/admins,
// only people who saved a number and agreed. The person who caused the event is skipped.
//
// Template "lead_alert" (Utility, en):
//   {{1}} project / enquiry   {{2}} name   {{3}} phone   {{4}} details   {{5}} source
//
// Secrets: WA_ALERT_TOKEN (permanent System User token; falls back to OTP_WA_TOKEN)
//          WA_ALERT_PHONE_NUMBER_ID (optional; otherwise looked up from WA_ALERT_WABA_ID's number CRM_WA_NUMBER)
//          WA_ALERT_TEMPLATE (default lead_alert), WA_ALERT_LANG (default en)
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GRAPH = `https://graph.facebook.com/${Deno.env.get("META_GRAPH_VERSION") ?? "v23.0"}`;
const WABA_ID = Deno.env.get("WA_ALERT_WABA_ID") ?? "1197709703207901";
const CRM_NUMBER = (Deno.env.get("CRM_WA_NUMBER") ?? "919490743366").replace(/\D/g, "");
const TEMPLATE = Deno.env.get("WA_ALERT_TEMPLATE") ?? "lead_alert";
const LANG = Deno.env.get("WA_ALERT_LANG") ?? "en";
const SOURCE: Record<string, string> = { meta: "Meta ads", google: "Google Ads", whatsapp: "WhatsApp", website: "Website", portal: "Property portal", manual: "Added by hand" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Template parameters may not contain new lines, tabs or more than 4 spaces in a row, and can't be empty. */
function param(v: unknown, max = 200): string {
  const s = String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  return (s || "-").slice(0, max);
}

function prettyPhone(p?: string | null): string {
  const d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return p ? String(p) : "-";
}

let phoneIdCache: string | null = Deno.env.get("WA_ALERT_PHONE_NUMBER_ID") ?? null;
async function phoneNumberId(token: string): Promise<string | null> {
  if (phoneIdCache) return phoneIdCache;
  const r = await fetch(`${GRAPH}/${WABA_ID}/phone_numbers?fields=id,display_phone_number&access_token=${encodeURIComponent(token)}`);
  const j = await r.json().catch(() => ({}));
  const hit = (j.data ?? []).find((n: any) => String(n.display_phone_number ?? "").replace(/\D/g, "") === CRM_NUMBER) ?? j.data?.[0];
  if (!hit?.id) { console.error("wa-lead-alert: phone number lookup failed", j.error?.message ?? JSON.stringify(j).slice(0, 200)); return null; }
  phoneIdCache = hit.id;
  return phoneIdCache;
}

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!ok) return json({ error: "Not allowed" }, 401);

  const { lead_id, kind = "new", actor = null } = await req.json().catch(() => ({}));
  if (!lead_id) return json({ error: "lead_id required" }, 400);

  // Tolerate copy-paste extras: spaces, line breaks, quotes, a "Bearer " prefix or "NAME=" in front.
  const rawToken = Deno.env.get("WA_ALERT_TOKEN") ?? Deno.env.get("OTP_WA_TOKEN") ?? "";
  const token = rawToken.replace(/^\s*(?:WA_ALERT_TOKEN\s*=\s*)?["']?\s*(?:Bearer\s+)?/i, "").replace(/["']?\s*$/, "").replace(/\s+/g, "") || null;
  if (rawToken && token) console.log("wa-lead-alert: token shape", { length: token.length, starts: token.slice(0, 3), cleaned: rawToken.length !== token.length });
  if (!token) { console.warn("wa-lead-alert: WA_ALERT_TOKEN not set"); return json({ skipped: "WA_ALERT_TOKEN not set" }); }

  const { data: lead } = await admin.from("leads")
    .select("id, workspace_id, name, phone, email, city, budget, message, source, source_detail, projects(name), workspaces(name)")
    .eq("id", lead_id).maybeSingle();
  if (!lead) return json({ skipped: "lead not found" });

  const { data: recips, error } = await admin.rpc("whatsapp_alert_recipients", { p_lead: lead_id });
  if (error) { console.error("wa-lead-alert: recipients", error.message); return json({ error: "recipients" }, 500); }
  const to = (recips ?? []).filter((r: any) => r.user_id !== actor && r.wa_phone);
  if (!to.length) return json({ sent: 0 });

  const pid = await phoneNumberId(token);
  if (!pid) return json({ error: "phone number id" }, 500);

  const project = (lead.projects as any)?.name ?? (lead.workspaces as any)?.name ?? "your project";
  const details = [lead.message, lead.budget && `Budget: ${lead.budget}`, lead.city, lead.email].filter(Boolean).join(", ");
  const source = [SOURCE[lead.source] ?? lead.source, lead.source_detail].filter(Boolean).join(" - ");
  const params = [param(project, 100), param(lead.name || "Not given", 80), param(prettyPhone(lead.phone), 30), param(details || "-", 300), param(source, 100)];

  let sent = 0;
  for (const r of to) {
    const res = await fetch(`${GRAPH}/${pid}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: String(r.wa_phone).replace(/\D/g, ""), type: "template",
        template: { name: TEMPLATE, language: { code: LANG }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] },
      }),
    });
    const j = await res.json().catch(() => ({}));
    const okSend = res.ok && !j.error;
    if (okSend) sent++;
    else console.error("wa-lead-alert: send failed", res.status, j.error?.code, j.error?.message);
    await admin.from("lead_activities").insert({
      lead_id: lead.id, workspace_id: lead.workspace_id, type: "alert",
      body: okSend ? `🔔 WhatsApp alert sent to ${r.full_name || "team member"}` : `⚠️ WhatsApp alert to ${r.full_name || "team member"} failed: ${j.error?.message ?? res.status}`,
      meta: { channel: "whatsapp", kind, user_id: r.user_id, message_id: j.messages?.[0]?.id ?? null },
    });
  }
  return json({ sent, of: to.length });
});
