// Supabase Auth "Send SMS" hook: delivers login / phone-verification OTPs through MSG91.
// Supabase creates and checks the code; this function only sends it.
// Dashboard: Authentication → Hooks → Send SMS → HTTPS → <project>/functions/v1/send-sms
// Secrets: SEND_SMS_HOOK_SECRET ("v1,whsec_…" from the hook page), MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID
import { Webhook } from "npm:standardwebhooks@1.0.0";

const fail = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { http_code: status, message } }), { status, headers: { "Content-Type": "application/json" } });

/** Indian mobile numbers only (stops SMS-pumping fraud to costly foreign numbers). Returns 91XXXXXXXXXX. */
export function indianMobile(raw: string | undefined | null): string | null {
  const d = String(raw ?? "").replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d.length === 10 ? d : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? "91" + ten : null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return fail(405, "POST only");
  const secret = (Deno.env.get("SEND_SMS_HOOK_SECRET") ?? "").replace("v1,whsec_", "");
  const authKey = Deno.env.get("MSG91_AUTH_KEY");
  const templateId = Deno.env.get("MSG91_OTP_TEMPLATE_ID");
  if (!secret || !authKey || !templateId) return fail(500, "SMS sending is not set up yet");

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
  const otp = event.sms?.otp;
  if (!/^\d{4,8}$/.test(otp ?? "")) return fail(400, "Bad code");

  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.search = new URLSearchParams({ template_id: templateId, mobile, otp: otp!, otp_expiry: "10", realTimeResponse: "1" }).toString();
  try {
    const r = await fetch(url, { method: "POST", headers: { authkey: authKey, "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.type === "error") {
      console.error("msg91", r.status, JSON.stringify(j).slice(0, 300));
      return fail(502, "Could not send the SMS. Please try again in a minute.");
    }
  } catch (e) {
    console.error("msg91 fetch", e);
    return fail(502, "Could not send the SMS. Please try again in a minute.");
  }
  return new Response("{}", { headers: { "Content-Type": "application/json" } });
});
