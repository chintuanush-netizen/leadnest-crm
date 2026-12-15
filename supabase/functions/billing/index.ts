// Billing actions for a signed-in workspace owner/admin:
//   { action: "status" }                         -> prices, key id, whether online payment is ready
//   { action: "subscribe", tier, cycle }          -> creates a Razorpay subscription, returns its id for Checkout
//   { action: "verify", payment_id, subscription_id, signature } -> checks Checkout's signature, activates the plan
//   { action: "cancel" }                           -> cancels at the end of the paid period
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, json } from "../_shared/leads.ts";
import { activate, billingReady, type Cycle, logEvent, planId, PRICES, rzp, rzpKeyId, type Tier, verifyCheckout } from "../_shared/billing.ts";

const TIER_NAMES: Record<string, string> = { starter: "Starter", pro: "Pro", business: "Business" };
/** A message if this workspace must not start a new paid plan right now, else null. */
export function paidPeriodLock(ws: { plan: string; ai_tier: string | null; paid_until: string | null; rzp_subscription_id: string | null; sub_status: string | null }): string | null {
  if (ws.plan !== "active" || !ws.paid_until) return null;
  const left = (Date.parse(ws.paid_until) - Date.now()) / 864e5;
  if (left <= 0) return null;
  const until = new Date(ws.paid_until).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const name = TIER_NAMES[ws.ai_tier ?? "pro"] ?? "Pro";
  const renewing = ws.rzp_subscription_id && !["cancelling", "cancelled", "halted", "completed"].includes(ws.sub_status ?? "");
  if (renewing) return `You're already on the ${name} plan and it renews automatically. To upgrade or change plans, message Leadnest on WhatsApp and we'll switch it without charging you twice.`;
  if (left > 7) return `You're on the ${name} plan until ${until}. You can renew in the last 7 days. To upgrade sooner, message Leadnest on WhatsApp.`;
  return null;
}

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
  if (!billingReady()) return json({ error: "Online payment is being set up. Please contact Leadnest on WhatsApp to subscribe." }, 503);

  const { data: ws } = await admin.from("workspaces").select("id, name, plan, ai_tier, billing_cycle, paid_until, rzp_subscription_id, sub_status").eq("id", workspace_id).maybeSingle();
  if (!ws) return json({ error: "Workspace not found" }, 404);

  try {
    if (action === "subscribe") {
      const tier = body.tier as Tier, cycle = body.cycle as Cycle;
      if (!PRICES[tier]?.[cycle]) return json({ error: "Unknown plan" }, 400);
      // Never charge for a plan while a paid plan is still running (trials can always buy).
      const lock = paidPeriodLock(ws);
      if (lock) return json({ error: lock, code: "plan_active" }, 409);
      const plan_id = await planId(tier, cycle);
      const sub = await rzp<{ id: string; short_url?: string }>("POST", "/subscriptions", {
        plan_id, quantity: 1, customer_notify: 1,
        total_count: cycle === "monthly" ? 120 : 10,
        notes: { workspace_id, tier, cycle, workspace_name: ws.name, user_email: user.email ?? "" },
      });
      await logEvent(workspace_id, "subscription.created", sub.id, PRICES[tier][cycle], { tier, cycle, by: user.email });
      return json({ subscription_id: sub.id, key_id: rzpKeyId(), amount: PRICES[tier][cycle] });
    }

    if (action === "verify") {
      const { payment_id, subscription_id, signature } = body as Record<string, string>;
      if (!payment_id || !subscription_id || !signature || !(await verifyCheckout(payment_id, subscription_id, signature))) {
        return json({ error: "Payment could not be verified. If money was deducted, it will be confirmed automatically within a few minutes." }, 400);
      }
      const sub = await rzp<{ id: string; status: string; current_end: number | null; notes: Record<string, string> }>("GET", `/subscriptions/${subscription_id}`);
      if (sub.notes?.workspace_id !== workspace_id) return json({ error: "This payment belongs to another workspace" }, 400);
      const previous = ws.rzp_subscription_id;
      const until = await activate({
        workspaceId: workspace_id, tier: sub.notes.tier as Tier, cycle: sub.notes.cycle as Cycle,
        subscriptionId: sub.id, status: sub.status, currentEnd: sub.current_end,
      });
      await logEvent(workspace_id, "checkout.verified", payment_id, null, { subscription_id });
      // Switched plans: stop the old subscription so it isn't charged again.
      if (previous && previous !== sub.id) {
        await rzp("POST", `/subscriptions/${previous}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => {});
      }
      return json({ ok: true, paid_until: until.toISOString() });
    }

    if (action === "cancel") {
      if (!ws.rzp_subscription_id) return json({ error: "No active subscription" }, 400);
      await rzp("POST", `/subscriptions/${ws.rzp_subscription_id}/cancel`, { cancel_at_cycle_end: 1 });
      await admin.from("workspaces").update({ sub_status: "cancelling" }).eq("id", workspace_id);
      await logEvent(workspace_id, "subscription.cancel_requested", null, null, { by: user.email });
      return json({ ok: true });
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Payment service error" }, 502);
  }
  return json({ error: "Unknown action" }, 400);
});
