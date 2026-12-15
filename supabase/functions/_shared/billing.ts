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
  const { data: ws } = await admin.from("workspaces").select("paid_until, rzp_subscription_id, pending_plan").eq("id", opts.workspaceId).maybeSingle();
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
    // A scheduled plan has now started: it's no longer pending.
    ...((ws?.pending_plan as PendingPlan | null)?.subscription_id === opts.subscriptionId ? { pending_plan: null } : {}),
  }).eq("id", opts.workspaceId);
  return until;
}

export async function logEvent(workspaceId: string | null, event: string, rzpId: string | null, amount: number | null, payload: unknown) {
  await admin.from("billing_events").insert({ workspace_id: workspaceId, event, rzp_id: rzpId, amount, payload: payload ?? {} })
    .then(() => {}, () => {});
}

// ---------- Plan changes (upgrade now, everything else at the end of the paid period) ----------
export const TIER_RANK: Record<Tier, number> = { starter: 0, pro: 1, business: 2 };
const DAY = 864e5;
/** Price per day in paise. */
export const dailyRate = (tier: Tier, cycle: Cycle) => PRICES[tier][cycle] / (cycle === "yearly" ? 365 : 30);

export interface PendingPlan { tier: Tier; cycle: Cycle; starts_at: string; subscription_id: string; amount: number }
export interface WsBilling {
  plan: string; ai_tier: string | null; billing_cycle: string | null; paid_until: string | null;
  rzp_subscription_id: string | null; sub_status: string | null; pending_plan: PendingPlan | null;
}
export type Quote =
  | { kind: "current" | "pending"; message: string }
  | { kind: "new"; charge_now: number; recurring: number; starts_at: null }
  | { kind: "upgrade"; charge_now: number; recurring: number; starts_at: string; days_left: number }
  | { kind: "scheduled"; charge_now: 0; recurring: number; starts_at: string };

const ENDED = ["cancelling", "cancelled", "halted", "completed", "expired"];
export const isRenewing = (ws: WsBilling) => !!ws.rzp_subscription_id && !ENDED.includes(ws.sub_status ?? "");
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * What choosing tier+cycle means for this workspace right now.
 * - No paid time left (trial, expired): a normal new plan, starting today.
 * - Higher tier: upgrade today, pay only the difference for the days left; full price from the end date.
 * - Same/lower tier or another cycle: nothing to pay today; the new plan starts when the paid period ends.
 * Paid time is never lost and nothing is ever charged twice.
 */
export function quote(ws: WsBilling, tier: Tier, cycle: Cycle, now = Date.now()): Quote {
  const recurring = PRICES[tier][cycle];
  const left = ws.plan === "active" && ws.paid_until ? Date.parse(ws.paid_until) - now : 0;
  if (left < 3600e3) return { kind: "new", charge_now: recurring, recurring, starts_at: null };
  const curTier = (ws.ai_tier ?? "pro") as Tier;
  const curCycle = (ws.billing_cycle === "yearly" ? "yearly" : "monthly") as Cycle;
  const pend = ws.pending_plan;
  if (pend) {
    return { kind: "pending", message: `You've already chosen ${TIER_NAME[pend.tier]} (${pend.cycle}) from ${fmtDate(pend.starts_at)}. Cancel that change first to pick something else.` };
  }
  if (tier === curTier && cycle === curCycle && isRenewing(ws)) {
    return { kind: "current", message: `You're already on ${TIER_NAME[tier]} (${cycle}) and it renews automatically.` };
  }
  const startsAt = new Date(ws.paid_until!).toISOString();
  if (TIER_RANK[tier] > TIER_RANK[curTier]) {
    const days = left / DAY;
    const diff = Math.max(100, Math.round(((dailyRate(tier, cycle) - dailyRate(curTier, curCycle)) * days) / 100) * 100);
    return { kind: "upgrade", charge_now: diff, recurring, starts_at: startsAt, days_left: Math.ceil(days) };
  }
  return { kind: "scheduled", charge_now: 0, recurring, starts_at: startsAt };
}

/** Cancel a Razorpay subscription: at cycle end if it has started, otherwise right away. Never throws. */
export async function stopSub(id: string, atCycleEnd: boolean) {
  if (atCycleEnd) {
    try { await rzp("POST", `/subscriptions/${id}/cancel`, { cancel_at_cycle_end: 1 }); return; } catch { /* not started yet: cancel now */ }
  }
  await rzp("POST", `/subscriptions/${id}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => {});
}

interface SubLike { id: string; status: string; start_at?: number | null; notes: Record<string, string> }

/**
 * Apply a paid upgrade or scheduled change (from Checkout verify or the webhook, whichever comes first).
 * Safe to run twice. Returns what was done.
 */
export async function applyChange(workspaceId: string, sub: SubLike): Promise<{ kind: string; paid_until: string | null; starts_at?: string } | null> {
  const kind = sub.notes?.kind;
  if (kind !== "upgrade" && kind !== "scheduled") return null;
  const { data: ws } = await admin.from("workspaces").select("paid_until, rzp_subscription_id, pending_plan").eq("id", workspaceId).maybeSingle();
  if (!ws) return null;
  const tier = sub.notes.tier as Tier, cycle = sub.notes.cycle as Cycle;
  const previous = ws.rzp_subscription_id && ws.rzp_subscription_id !== sub.id ? ws.rzp_subscription_id as string : null;
  if (kind === "upgrade") {
    if (ws.rzp_subscription_id === sub.id) return { kind, paid_until: ws.paid_until }; // already applied
    await admin.from("workspaces").update({
      ai_tier: tier, billing_cycle: cycle, rzp_subscription_id: sub.id, sub_status: sub.status, pending_plan: null,
    }).eq("id", workspaceId);
    if (previous) await stopSub(previous, false);
    await logEvent(workspaceId, "plan.upgraded", sub.id, null, { tier, cycle });
    return { kind, paid_until: ws.paid_until };
  }
  const starts = sub.start_at ? new Date(sub.start_at * 1000).toISOString() : (ws.paid_until as string);
  if ((ws.pending_plan as PendingPlan | null)?.subscription_id === sub.id) return { kind, paid_until: ws.paid_until, starts_at: starts };
  const pending: PendingPlan = { tier, cycle, starts_at: starts, subscription_id: sub.id, amount: PRICES[tier][cycle] };
  await admin.from("workspaces").update({ pending_plan: pending, ...(previous ? { sub_status: "cancelling" } : {}) }).eq("id", workspaceId);
  if (previous) await stopSub(previous, true); // the old plan runs to its end, then stops
  await logEvent(workspaceId, "plan.change_scheduled", sub.id, null, pending);
  return { kind, paid_until: ws.paid_until, starts_at: starts };
}
