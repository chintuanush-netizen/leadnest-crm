// WhatsApp number for lead alerts, verified by a one-time code (signed-in user only).
//   { action: "send", phone, consent: true }  -> sends a 6-digit code on WhatsApp (SMS backup if set up)
//   { action: "verify", code }                 -> saves the number and switches alerts on
//   { action: "use_login" }                    -> uses the already-verified login mobile, no code needed
//   { action: "save", phone, consent: true }   -> launch mode: saves the typed number directly (no code)
//   { action: "remove" }                       -> removes the number and switches alerts off
//   { action: "start_inbound", consent: true } -> code + wa.me link; the client SENDS "VERIFY LN-<code>"
//                                                 to the Leadnest CRM number and wa-inbox saves their number
//                                                 (works without an Authentication template)
// Uses the same WhatsApp "authentication" template as login codes:
//   OTP_WA_PHONE_NUMBER_ID, OTP_WA_TOKEN, OTP_WA_TEMPLATE, OTP_WA_LANG (default "en")
//   SMS backup (optional): MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const GRAPH = `https://graph.facebook.com/${Deno.env.get("META_GRAPH_VERSION") ?? "v23.0"}`;
const CODE_MINUTES = 10, RESEND_SECONDS = 30, MAX_SENDS_PER_HOUR = 5, MAX_TRIES = 5;

/** +91XXXXXXXXXX from anything typed, or null (Indian mobiles only). */
function indianMobile(raw: unknown): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d.length === 10 ? d : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? "+91" + ten : null;
}

async function hash(userId: string, code: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${userId}:${code}`));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

const CRM_WA_NUMBER = Deno.env.get("CRM_WA_NUMBER") ?? "919490743366", INBOUND_MINUTES = 15;

/** sha256 of the bare code (no user id): wa-inbox looks the request up by code. */
async function hashCode(code: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function newCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

async function viaWhatsApp(to: string, otp: string): Promise<string | null> {
  const id = Deno.env.get("OTP_WA_PHONE_NUMBER_ID"), token = Deno.env.get("OTP_WA_TOKEN"), template = Deno.env.get("OTP_WA_TEMPLATE");
  if (!id || !token || !template) return "WhatsApp not set up";
  try {
    const r = await fetch(`${GRAPH}/${id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: to.replace(/\D/g, ""), type: "template",
        template: {
          name: template, language: { code: Deno.env.get("OTP_WA_LANG") ?? "en" },
          components: [
            { type: "body", parameters: [{ type: "text", text: otp }] },
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: otp }] },
          ],
        },
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) return `WhatsApp: ${j.error?.message ?? r.status}`;
    return null;
  } catch (e) { return `WhatsApp: ${e instanceof Error ? e.message : e}`; }
}

async function viaSms(to: string, otp: string): Promise<string | null> {
  const authKey = Deno.env.get("MSG91_AUTH_KEY"), templateId = Deno.env.get("MSG91_OTP_TEMPLATE_ID");
  if (!authKey || !templateId) return "SMS not set up";
  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.search = new URLSearchParams({ template_id: templateId, mobile: to.replace(/\D/g, ""), otp, otp_expiry: String(CODE_MINUTES), realTimeResponse: "1" }).toString();
  try {
    const r = await fetch(url, { method: "POST", headers: { authkey: authKey, "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.type === "error") return `SMS: ${j.message ?? r.status}`;
    return null;
  } catch (e) { return `SMS: ${e instanceof Error ? e.message : e}`; }
}

async function saveNumber(userId: string, phone: string) {
  const { error } = await admin.from("profiles").update({
    wa_alert_phone: phone, wa_alert_verified_at: new Date().toISOString(),
    whatsapp_new_leads: true, wa_alert_consent_at: new Date().toISOString(),
  }).eq("id", userId);
  if (error) throw error;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Please sign in again." }, 401);
  const body = await req.json().catch(() => ({}));

  try {
    if (body.action === "remove") {
      await admin.from("profiles").update({ wa_alert_phone: null, wa_alert_verified_at: null, whatsapp_new_leads: false }).eq("id", user.id);
      await admin.from("wa_alert_otps").delete().eq("user_id", user.id);
      await admin.from("wa_verify_requests").delete().eq("user_id", user.id);
      return json({ ok: true });
    }

    // Launch mode: save the number the user typed as-is (no code). Consent is required.
    if (body.action === "save") {
      if (body.consent !== true) return json({ error: "Tick \"I agree to get lead alerts on WhatsApp\" first." }, 400);
      const phone = indianMobile(body.phone);
      if (!phone) return json({ error: "Enter a 10-digit Indian mobile number." }, 400);
      await saveNumber(user.id, phone);
      return json({ ok: true, phone });
    }

    // Client sends "VERIFY LN-123456" to the Leadnest CRM number; wa-inbox matches it.
    if (body.action === "start_inbound") {
      if (body.consent !== true) return json({ error: "Tick \"I agree to get lead alerts on WhatsApp\" first." }, 400);
      const since = new Date(Date.now() - 3600_000).toISOString();
      const { count } = await admin.from("wa_verify_requests").select("code_hash", { count: "exact", head: true })
        .eq("user_id", user.id).gte("created_at", since);
      if ((count ?? 0) >= 10) return json({ error: "Too many tries. Please try again in an hour." }, 429);
      // Earlier codes stay valid until they expire (the client may send an older one); all are removed on success.
      const code = newCode();
      const { error } = await admin.from("wa_verify_requests").insert({
        code_hash: await hashCode(code), user_id: user.id, expires_at: new Date(Date.now() + INBOUND_MINUTES * 60_000).toISOString(),
      });
      if (error) throw error;
      const text = `VERIFY LN-${code}`;
      return json({ ok: true, text, minutes: INBOUND_MINUTES, link: `https://wa.me/${CRM_WA_NUMBER}?text=${encodeURIComponent(text)}` });
    }

    if (body.action === "use_login") {
      if (body.consent !== true) return json({ error: "Tick \"I agree to get lead alerts on WhatsApp\" first." }, 400);
      const { data: p } = await admin.from("profiles").select("phone").eq("id", user.id).maybeSingle();
      const phone = indianMobile(p?.phone);
      if (!phone) return json({ error: "Your login mobile isn't verified. Add a WhatsApp number instead." }, 400);
      await saveNumber(user.id, phone);
      return json({ ok: true, phone });
    }

    if (body.action === "send") {
      if (body.consent !== true) return json({ error: "Tick \"I agree to get lead alerts on WhatsApp\" first." }, 400);
      const phone = indianMobile(body.phone);
      if (!phone) return json({ error: "Enter a 10-digit Indian mobile number." }, 400);

      // Already verified as the login mobile: no code needed
      const { data: p } = await admin.from("profiles").select("phone").eq("id", user.id).maybeSingle();
      if (indianMobile(p?.phone) === phone) {
        await saveNumber(user.id, phone);
        return json({ ok: true, verified: true, phone });
      }

      const now = Date.now();
      const { data: prev } = await admin.from("wa_alert_otps").select("sent_at, window_start, send_count").eq("user_id", user.id).maybeSingle();
      if (prev && now - new Date(prev.sent_at).getTime() < RESEND_SECONDS * 1000) {
        return json({ error: `Please wait ${RESEND_SECONDS} seconds before asking for a new code.` }, 429);
      }
      const freshWindow = !prev || now - new Date(prev.window_start).getTime() > 3600_000;
      const count = freshWindow ? 1 : prev!.send_count + 1;
      if (count > MAX_SENDS_PER_HOUR) return json({ error: "Too many codes sent. Please try again in an hour." }, 429);

      const code = newCode();
      const { error } = await admin.from("wa_alert_otps").upsert({
        user_id: user.id, phone, code_hash: await hash(user.id, code),
        expires_at: new Date(now + CODE_MINUTES * 60_000).toISOString(), attempts: 0,
        sent_at: new Date(now).toISOString(),
        window_start: freshWindow ? new Date(now).toISOString() : prev!.window_start, send_count: count,
      });
      if (error) throw error;

      const waErr = await viaWhatsApp(phone, code);
      if (!waErr) return json({ ok: true, sent_to: phone, channel: "whatsapp" });
      const smsErr = await viaSms(phone, code);
      if (!smsErr) return json({ ok: true, sent_to: phone, channel: "sms" });
      console.error("wa-alert-number delivery failed", phone.slice(0, 5) + "…", waErr, "|", smsErr);
      return json({ error: "We couldn't send the code. Check this number uses WhatsApp, then try again." }, 502);
    }

    if (body.action === "verify") {
      const code = String(body.code ?? "").replace(/\D/g, "");
      if (code.length !== 6) return json({ error: "Enter the 6-digit code from WhatsApp." }, 400);
      const { data: row } = await admin.from("wa_alert_otps").select("*").eq("user_id", user.id).maybeSingle();
      if (!row || new Date(row.expires_at).getTime() < Date.now()) return json({ error: "That code has expired. Send a new code." }, 400);
      if (row.attempts >= MAX_TRIES) return json({ error: "Too many wrong tries. Send a new code." }, 429);
      if (await hash(user.id, code) !== row.code_hash) {
        await admin.from("wa_alert_otps").update({ attempts: row.attempts + 1 }).eq("user_id", user.id);
        return json({ error: "That code is wrong. Check WhatsApp and try again." }, 400);
      }
      await saveNumber(user.id, row.phone);
      await admin.from("wa_alert_otps").delete().eq("user_id", user.id);
      return json({ ok: true, phone: row.phone });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("wa-alert-number", user.id, e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
