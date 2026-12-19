// Incoming WhatsApp messages to the shared "Leadnest CRM" number (+91 94907 43366).
//
//   Callback URL:  {SUPABASE_URL}/functions/v1/wa-inbox     (deploy with --no-verify-jwt)
//   Verify token:  WA_INBOX_VERIFY_TOKEN (falls back to the value below)
//   Field:         messages
//
// A message "VERIFY <code>" from a client verifies that client's WhatsApp number for lead alerts:
// the code was created by wa-alert-number (action "start_inbound") for one signed-in user.
// Every payload must carry Meta's signature (META_APP_SECRET); anything else is ignored.
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const VERIFY_TOKEN = Deno.env.get("WA_INBOX_VERIFY_TOKEN") ?? "lnwa_8bb609fff317ba65a6070c97";

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function signatureOk(raw: string, header: string | null): Promise<boolean> {
  const secret = Deno.env.get("META_APP_SECRET");
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
  const expected = header.slice(7);
  if (hex.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** "VERIFY LN-482913", "verify ln482913", "Verify: LN 482913" -> "482913" */
function verifyCode(text: string): string | null {
  const m = text.match(/verify\W*(?:ln\W*)?(\d{6})\b/i);
  return m ? m[1] : null;
}

async function handleVerify(fromWaId: string, code: string) {
  const digits = fromWaId.replace(/\D/g, "");
  const phone = digits.length === 12 && digits.startsWith("91") ? "+" + digits : null;
  const { data: req } = await admin.from("wa_verify_requests").select("user_id, expires_at").eq("code_hash", await sha256(code)).maybeSingle();
  if (!req) { console.warn("wa-inbox: unknown or used code from", digits.slice(0, 5) + "…"); return; }
  if (new Date(req.expires_at).getTime() < Date.now()) { console.warn("wa-inbox: expired code"); return; }
  if (!phone || !/^\+91[6-9]\d{9}$/.test(phone)) { console.warn("wa-inbox: non-Indian number, not saved", digits.slice(0, 5) + "…"); return; }
  const now = new Date().toISOString();
  const { error } = await admin.from("profiles").update({
    wa_alert_phone: phone, wa_alert_verified_at: now, whatsapp_new_leads: true, wa_alert_consent_at: now,
  }).eq("id", req.user_id);
  if (error) { console.error("wa-inbox: save failed", error.message); return; }
  await admin.from("wa_verify_requests").delete().eq("user_id", req.user_id);
  console.log("wa-inbox: verified alert number for", req.user_id);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("POST only", { status: 405 });

  const raw = await req.text();
  if (!(await signatureOk(raw, req.headers.get("x-hub-signature-256")))) return new Response("Bad signature", { status: 401 });

  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response("ok"); }
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      for (const m of change.value?.messages ?? []) {
        const text: string = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? "";
        const code = verifyCode(text);
        try {
          if (code) await handleVerify(m.from, code);
        } catch (e) { console.error("wa-inbox: message failed", e); }
      }
    }
  }
  return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
});
