// Razorpay subscriptions: prices, API helper and "activate this workspace" logic.
// Secrets: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
import { admin } from "./leads.ts";

export type Tier = "starter" | "pro" | "business";
export type Cycle = "monthly" | "yearly";

/** Prices in paise. Prices are exclusive of GST (Leadnest is not GST-registered yet). */
export const PRICES: Record<Tier, Record<Cycle, number>> = {
  starter: { monthly: 99_900, yearly: 9_99_000 },
  pro: { monthly: 2_99_900, yearly: 29_99_000 },
  business: { monthly: 9_99_900, yearly: 99_99_000 },
};
export const TIER_NAME: Record<Tier, string> = { starter: "Starter", pro: "Pro", business: "Business" };

export const rzpKeyId = () => Deno.env.get("RAZORPAY_KEY_ID") ?? "";
const rzpSecret = () => Deno.env.get("RAZORPAY_KEY_SECRET") ?? "";
export const billingReady = () => Boolean(rzpKeyId() && rzpSecret());

export async function rzp<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { Authorization: "Basic " + btoa(`${rzpKeyId()}:${rzpSecret()}`), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.description ?? `Razorpay error ${r.status}`);
  return j as T;
}

export async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export const verifyCheckout = async (paymentId: string, subscriptionId: string, signature: string) =>
  safeEqual(await hmacHex(rzpSecret(), `${paymentId}|${subscriptionId}`), signature);

/** Razorpay plan id for tier+cycle, created once and cached in billing_plans. */
export async function planId(tier: Tier, cycle: Cycle): Promise<string> {
  const key = `${tier}_${cycle}`;
  const amount = PRICES[tier][cycle];
  const { data } = await admin.from("billing_plans").select("rzp_plan_id, amount").eq("key", key).maybeSingle();
  if (data && data.amount === amount) return data.rzp_plan_id;
  const plan = await rzp<{ id: string }>("POST", "/plans", {
    period: cycle, interval: 1,
    item: { name: `Leadnest CRM ${TIER_NAME[tier]} (${cycle})`, amount, currency: "INR", description: "Leadnest CRM subscription" },
    notes: { key },
  });
  await admin.from("billing_plans").upsert({ key, rzp_plan_id: plan.id, amount });
  return plan.id;
}

/** Turn a paid subscription into an active workspace plan. */
export async function activate(opts: {
  workspaceId: string; tier: Tier; cycle: Cycle; subscriptionId: string; status: string; currentEnd?: number | null;
}) {
  const { data: ws } = await admin.from("workspaces").select("paid_until, rzp_subscription_id").eq("id", opts.workspaceId).maybeSingle();
  const fallback = new Date();
  if (opts.cycle === "yearly") fallback.setFullYear(fallback.getFullYear() + 1); else fallback.setMonth(fallback.getMonth() + 1);
  let until = opts.currentEnd ? new Date(opts.currentEnd * 1000) : fallback;
  // Same subscription renewing: never shorten what's already paid.
  if (ws?.rzp_subscription_id === opts.subscriptionId && ws?.paid_until && Date.parse(ws.paid_until) > until.getTime()) {
    until = new Date(ws.paid_until);
  }
  until = new Date(until.getTime() + 2 * 864e5); // 2-day grace for renewal retries
  await admin.from("workspaces").update({
    plan: "active", ai_tier: opts.tier, billing_cycle: opts.cycle, rzp_subscription_id: opts.subscriptionId,
    sub_status: opts.status, paid_until: until.toISOString(),
  }).eq("id", opts.workspaceId);
  return until;
}

export async function logEvent(workspaceId: string | null, event: string, rzpId: string | null, amount: number | null, payload: unknown) {
  await admin.from("billing_events").insert({ workspace_id: workspaceId, event, rzp_id: rzpId, amount, payload: payload ?? {} })
    .then(() => {}, () => {});
}
