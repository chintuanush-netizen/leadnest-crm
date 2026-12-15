// Billing actions for a signed-in workspace owner/admin:
//   { action: "status" }                         -> prices, key id, whether online payment is ready
//   { action: "quotes" }                         -> what each plan would cost today (upgrade / scheduled / new)
//   { action: "subscribe", tier, cycle }          -> creates (or reuses) a Razorpay subscription for Checkout
//   { action: "verify", payment_id, subscription_id, signature } -> checks Checkout's signature, applies the plan
//   { action: "cancel" }                           -> stops renewal; access continues to the end of the paid period
//   { action: "cancel_change" }                    -> drops a plan change scheduled for the end of the period
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, json } from "../_shared/leads.ts";
import {
  activate, applyChange, billingReady, type Cycle, fmtDate, logEvent, planId, PRICES, quote, rzp, rzpKeyId, stopSub,
  type Tier, TIER_NAME, verifyCheckout, type WsBilling,
} from "../_shared/billing.ts";

const TIERS: Tier[] = ["starter", "pro", "business"];
const CYCLES: Cycle[] = ["monthly", "yearly"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);

  const body = await req.json().catch(() => ({}));
  const { action, workspace_id } = body as { action?: string; workspace_id?: string };

  if (action === "status") return json({ ready: billingReady(), key_id: billingReady() ? rzpKeyId() : null, prices: PRICES });
  if (!workspace_id) return json({ error: "workspace_id is required" }, 400);

  const { data: member } = await admin.from("workspace_members").select("role")
    .eq("workspace_id", workspace_id).eq("user_id", user.id).maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) return json({ error: "Only the workspace owner or an admin can manage billing" }, 403);

  const { data: row } = await admin.from("workspaces")
    .select("id, name, plan, ai_tier, billing_cycle, paid_until, rzp_subscription_id, sub_status, pending_plan")
    .eq("id", workspace_id).maybeSingle();
  if (!row) return json({ error: "Workspace not found" }, 404);
  const ws = row as typeof row & WsBilling;

  if (action === "quotes") {
    const out: Record<string, Record<string, unknown>> = {};
    for (const t of TIERS) { out[t] = {}; for (const c of CYCLES) out[t][c] = quote(ws, t, c); }
    return json({ quotes: out, pending: ws.pending_plan });
  }

  if (!billingReady()) return json({ error: "Online payment is being set up. Please email contact@leadnestmarketingco.com to subscribe." }, 503);

  try {
    if (action === "subscribe") {
      const tier = body.tier as Tier, cycle = body.cycle as Cycle;
      if (!PRICES[tier]?.[cycle]) return json({ error: "Unknown plan" }, 400);
      const q = quote(ws, tier, cycle);
      if ("message" in q) return json({ error: q.message, code: q.kind }, 409);
      if (typeof body.expect === "number" && body.expect !== q.charge_now) {
        return json({ error: "The price changed since you opened this page. Please check the new amount.", code: "stale_quote", quote: q }, 409);
      }
      const key = `${tier}|${cycle}|${q.kind}|${q.charge_now}|${q.starts_at ?? ""}`;

      // Opened checkout before and closed it? Reuse that unpaid subscription instead of making another.
      const { data: recent } = await admin.from("billing_events").select("rzp_id, payload")
        .eq("workspace_id", workspace_id).eq("event", "subscription.created")
        .gte("created_at", new Date(Date.now() - 30 * 60e3).toISOString())
        .order("created_at", { ascending: false }).limit(5);
      for (const e of recent ?? []) {
        if ((e.payload as any)?.key !== key || !e.rzp_id) continue;
        const old = await rzp<{ id: string; status: string }>("GET", `/subscriptions/${e.rzp_id}`).catch(() => null);
        if (old?.status === "created") return json({ subscription_id: old.id, key_id: rzpKeyId(), quote: q, reused: true });
      }

      const plan_id = await planId(tier, cycle);
      const req: Record<string, unknown> = {
        plan_id, quantity: 1, customer_notify: 1,
        total_count: cycle === "monthly" ? 120 : 10,
        notes: { workspace_id, tier, cycle, kind: q.kind, workspace_name: ws.name, user_email: user.email ?? "" },
      };
      if (q.starts_at) req.start_at = Math.floor(Date.parse(q.starts_at) / 1000);
      if (q.kind === "upgrade") {
        req.addons = [{ item: { name: `Upgrade to ${TIER_NAME[tier]} for the ${q.days_left} days left`, amount: q.charge_now, currency: "INR" } }];
      }
      const sub = await rzp<{ id: string }>("POST", "/subscriptions", req);
      await logEvent(workspace_id, "subscription.created", sub.id, q.charge_now, { tier, cycle, kind: q.kind, key, by: user.email });
      return json({ subscription_id: sub.id, key_id: rzpKeyId(), quote: q });
    }

    if (action === "verify") {
      const { payment_id, subscription_id, signature } = body as Record<string, string>;
      if (!payment_id || !subscription_id || !signature || !(await verifyCheckout(payment_id, subscription_id, signature))) {
        return json({ error: "Payment could not be verified. If money was deducted, it will be confirmed automatically within a few minutes." }, 400);
      }
      const sub = await rzp<{ id: string; status: string; current_end: number | null; start_at: number | null; notes: Record<string, string> }>("GET", `/subscriptions/${subscription_id}`);
      if (sub.notes?.workspace_id !== workspace_id) return json({ error: "This payment belongs to another workspace" }, 400);
      const tier = sub.notes.tier as Tier, cycle = sub.notes.cycle as Cycle, kind = sub.notes.kind ?? "new";
      const previous = ws.rzp_subscription_id && ws.rzp_subscription_id !== sub.id ? ws.rzp_subscription_id : null;
      await logEvent(workspace_id, "checkout.verified", payment_id, null, { subscription_id, kind });

      const changed = await applyChange(workspace_id, sub);
      if (changed) return json({ ok: true, tier, ...changed });

      const until = await activate({ workspaceId: workspace_id, tier, cycle, subscriptionId: sub.id, status: sub.status, currentEnd: sub.current_end });
      if (previous) await stopSub(previous, false);
      return json({ ok: true, kind, tier, paid_until: until.toISOString() });
    }

    if (action === "cancel") {
      if (!ws.rzp_subscription_id) return json({ error: "No active subscription" }, 400);
      await stopSub(ws.rzp_subscription_id, true);
      await admin.from("workspaces").update({ sub_status: "cancelling" }).eq("id", workspace_id);
      await logEvent(workspace_id, "subscription.cancel_requested", null, null, { by: user.email });
      return json({ ok: true });
    }

    if (action === "cancel_change") {
      const p = ws.pending_plan;
      if (!p) return json({ error: "No plan change is scheduled" }, 400);
      await stopSub(p.subscription_id, false);
      await admin.from("workspaces").update({ pending_plan: null }).eq("id", workspace_id);
      await logEvent(workspace_id, "plan_change.cancelled", p.subscription_id, null, { by: user.email, pending: p });
      return json({ ok: true, message: `Cancelled. Your current plan stays until ${fmtDate(ws.paid_until!)}.` });
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Payment service error" }, 502);
  }
  return json({ error: "Unknown action" }, 400);
});
