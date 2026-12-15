// Supabase Auth "Send SMS" hook: delivers login / phone-verification codes.
// Supabase creates and checks the code; this function only delivers it.
//   1st: WhatsApp (Meta Cloud API, "authentication" template with a copy-code button) — no DLT needed
//   2nd (optional backup): SMS via MSG91 — needs DLT; used only if its secrets are set
// Dashboard: Authentication → Hooks → Send SMS → HTTPS → <project>/functions/v1/send-sms
// Secrets: SEND_SMS_HOOK_SECRET ("v1,whsec_…" from the hook page)
//   WhatsApp: OTP_WA_PHONE_NUMBER_ID, OTP_WA_TOKEN, OTP_WA_TEMPLATE (template name), OTP_WA_LANG (default "en")
//   SMS backup: MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID
import { Webhook } from "npm:standardwebhooks@1.0.0";

const GRAPH = `https://graph.facebook.com/${Deno.env.get("META_GRAPH_VERSION") ?? "v23.0"}`;

const fail = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { http_code: status, message } }), { status, headers: { "Content-Type": "application/json" } });

/** Indian mobile numbers only (stops OTP-pumping fraud to costly foreign numbers). Returns 91XXXXXXXXXX. */
export function indianMobile(raw: string | undefined | null): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d.length === 10 ? d : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? "91" + ten : null;
}

async function viaWhatsApp(mobile: string, otp: string): Promise<string | null> {
  const id = Deno.env.get("OTP_WA_PHONE_NUMBER_ID"), token = Deno.env.get("OTP_WA_TOKEN"), template = Deno.env.get("OTP_WA_TEMPLATE");
  if (!id || !token || !template) return "WhatsApp not set up";
  try {
    const r = await fetch(`${GRAPH}/${id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: mobile, type: "template",
        template: {
          name: template, language: { code: Deno.env.get("OTP_WA_LANG") ?? "en" },
          components: [
            { type: "body", parameters: [{ type: "text", text: otp }] },
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: otp }] }, // copy-code button
          ],
        },
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) return `WhatsApp: ${j.error?.message ?? r.status}`;
    return null;
  } catch (e) { return `WhatsApp: ${e instanceof Error ? e.message : e}`; }
}

async function viaSms(mobile: string, otp: string): Promise<string | null> {
  const authKey = Deno.env.get("MSG91_AUTH_KEY"), templateId = Deno.env.get("MSG91_OTP_TEMPLATE_ID");
  if (!authKey || !templateId) return "SMS not set up";
  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.search = new URLSearchParams({ template_id: templateId, mobile, otp, otp_expiry: "10", realTimeResponse: "1" }).toString();
  try {
    const r = await fetch(url, { method: "POST", headers: { authkey: authKey, "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.type === "error") return `SMS: ${j.message ?? r.status}`;
    return null;
  } catch (e) { return `SMS: ${e instanceof Error ? e.message : e}`; }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return fail(405, "POST only");
  const secret = (Deno.env.get("SEND_SMS_HOOK_SECRET") ?? "").replace("v1,whsec_", "");
  if (!secret) return fail(500, "Login codes are not set up yet");

  const payload = await req.text();
  let event: { user: { phone?: string; phone_change?: string }; sms: { otp: string; phone?: string } };
  try {
    event = new Webhook(secret).verify(payload, Object.fromEntries(req.headers)) as typeof event;
  } catch {
    return fail(401, "Invalid signature");
  }

  // New number when changing phone, otherwise the sign-in number
  const mobile = indianMobile(event.sms?.phone || event.user?.phone_change || event.user?.phone);
  if (!mobile) return fail(400, "Please use an Indian mobile number (+91).");
  const otp = event.sms?.otp ?? "";
  if (!/^\d{4,8}$/.test(otp)) return fail(400, "Bad code");

  const waErr = await viaWhatsApp(mobile, otp);
  if (!waErr) return new Response("{}", { headers: { "Content-Type": "application/json" } });
  const smsErr = await viaSms(mobile, otp);
  if (!smsErr) return new Response("{}", { headers: { "Content-Type": "application/json" } });

  console.error("otp delivery failed", mobile.slice(0, 4) + "…", waErr, "|", smsErr);
  return fail(502, "Could not send the code. Check the number is on WhatsApp, or try again in a minute.");
});
