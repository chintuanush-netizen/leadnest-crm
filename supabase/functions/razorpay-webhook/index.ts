// Razorpay webhook: keeps plans in sync with renewals, failures and cancellations.
// Razorpay dashboard → Settings → Webhooks → URL: <project>/functions/v1/razorpay-webhook,
// secret = RAZORPAY_WEBHOOK_SECRET, events: subscription.* and payment.failed.
import { admin, json } from "../_shared/leads.ts";
import { activate, applyChange, type Cycle, hmacHex, safeEqual, type Tier } from "../_shared/billing.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: true });
  const secret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
  const raw = await req.text();
  const sig = req.headers.get("x-razorpay-signature") ?? "";
  if (!secret || !safeEqual(await hmacHex(secret, raw), sig)) return json({ error: "Bad signature" }, 401);

  const evt = JSON.parse(raw);
  const event: string = evt.event ?? "";
  const sub = evt.payload?.subscription?.entity;
  const pay = evt.payload?.payment?.entity;
  const wsId: string | null = sub?.notes?.workspace_id ?? pay?.notes?.workspace_id ?? null;
  const eventId = req.headers.get("x-razorpay-event-id") ?? `${event}:${pay?.id ?? sub?.id ?? ""}`;

  // Razorpay retries deliveries: the unique index on (event, rzp_id) makes each one count once.
  const { error: dup } = await admin.from("billing_events").insert({
    workspace_id: wsId, event, rzp_id: eventId, amount: pay?.amount ?? null, payload: evt,
  });
  if (dup?.code === "23505") return json({ ok: true, duplicate: true });
  if (!wsId || !sub) return json({ ok: true });

  const { data: ws } = await admin.from("workspaces").select("rzp_subscription_id, pending_plan").eq("id", wsId).maybeSingle();
  const current = ws?.rzp_subscription_id === sub.id;

  switch (event) {
    case "subscription.authenticated":
      // Upgrade paid / next plan chosen, even if the browser closed before Checkout confirmed it.
      await applyChange(wsId, sub);
      break;
    case "subscription.activated":
    case "subscription.charged":
    case "subscription.resumed":
      await activate({ workspaceId: wsId, tier: sub.notes.tier as Tier, cycle: sub.notes.cycle as Cycle, subscriptionId: sub.id, status: sub.status, currentEnd: sub.current_end });
      break;
    case "subscription.pending":
    case "subscription.halted":
    case "subscription.paused":
    case "subscription.cancelled":
    case "subscription.completed":
      // Access continues until paid_until; the app locks itself after that.
      if (current) await admin.from("workspaces").update({ sub_status: sub.status }).eq("id", wsId);
      // A plan change waiting for the end of the period was stopped: forget it.
      if (["subscription.cancelled", "subscription.halted", "subscription.completed"].includes(event)
          && (ws?.pending_plan as { subscription_id?: string } | null)?.subscription_id === sub.id) {
        await admin.from("workspaces").update({ pending_plan: null }).eq("id", wsId);
      }
      break;
  }
  return json({ ok: true });
});
