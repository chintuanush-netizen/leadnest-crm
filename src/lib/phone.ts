import type { Session } from "@supabase/supabase-js";

/**
 * Phone (OTP) login is switched on once MSG91 + the Supabase SMS hook are set up.
 * Before that, open the site once with ?phonelogin=1 to try it on your own device (?phonelogin=0 turns it off).
 */
const BUILD_ON = import.meta.env.VITE_PHONE_LOGIN === "1";
function readFlag(): boolean {
  try {
    const q = new URLSearchParams(location.search).get("phonelogin");
    if (q === "1" || q === "0") localStorage.setItem("ln-phone-login", q);
    return BUILD_ON || localStorage.getItem("ln-phone-login") === "1";
  } catch { return BUILD_ON; }
}
export const PHONE_LOGIN = readFlag();

/** 10-digit Indian mobile from anything typed (+91, spaces, leading 0), or null. */
export function tenDigits(raw: string): string | null {
  const d = raw.replace(/\D/g, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d.length === 10 ? d : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? ten : null;
}
export const e164 = (ten: string) => `+91${ten}`;

/** "+91 98765 43210" from "919876543210" / "+919876543210". */
export function prettyPhone(p?: string | null): string {
  if (!p) return "";
  const d = p.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return p.startsWith("+") ? p : `+${d}`;
}

/** What to show for "signed in as". */
export const accountLabel = (s?: Session | null) => s?.user.email || prettyPhone(s?.user.phone) || "your account";

/** Friendlier text for common auth errors. */
export function otpError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("expired") || m.includes("invalid") && m.includes("otp") || m.includes("token has expired")) return "That code is wrong or has expired. Check WhatsApp or send a new code.";
  if (m.includes("rate") || m.includes("too many") || m.includes("security purposes")) return "Too many attempts. Please wait a minute and try again.";
  if (m.includes("indian mobile")) return "Please use an Indian mobile number (+91).";
  if (m.includes("could not send")) return "We couldn't send the code. Check this number uses WhatsApp, then try again.";
  if (m.includes("already") && m.includes("registered") || m.includes("phone_exists")) return "This number is already linked to another Leadnest account.";
  if (m.includes("unsupported phone provider") || m.includes("phone") && m.includes("disabled") || m.includes("not set up")) return "Mobile login isn't available yet. Please use email for now.";
  return message;
}
