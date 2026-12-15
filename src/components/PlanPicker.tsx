import { isApp } from "../lib/native";
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import { contactLink } from "../lib/plan";

export type Tier = "starter" | "pro" | "business";
export type Cycle = "monthly" | "yearly";

export const PLANS: { tier: Tier; name: string; for: string; monthly: number; yearly: number; popular?: boolean; features: string[] }[] = [
  { tier: "starter", name: "Starter", for: "Solo agents & channel partners", monthly: 999, yearly: 9990,
    features: ["2 team members", "3 lead sources", "Follow-ups, call log, import & export", "Automatic AI lead scoring", "100 AI WhatsApp drafts & notes / month", "30 Ask AI questions / month"] },
  { tier: "pro", name: "Pro", for: "Builders & sales teams", monthly: 2999, yearly: 29990, popular: true,
    features: ["10 team members", "Unlimited lead sources", "Everything in Starter", "Automatic WhatsApp first reply", "500 AI WhatsApp drafts & notes / month", "200 Ask AI questions / month", "Same-day WhatsApp support"] },
  { tier: "business", name: "Business", for: "Large builders & agencies", monthly: 9999, yearly: 99990,
    features: ["30 team members", "Unlimited lead sources", "Everything in Pro", "2,500 AI WhatsApp drafts & notes / month", "1,000 Ask AI questions / month", "Priority support + setup done for you"] },
];

const inr = (n: number) => "₹" + n.toLocaleString("en-IN");

function loadCheckout(): Promise<void> {
  if ((window as any).Razorpay) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => ok(); s.onerror = () => fail(new Error("Could not load Razorpay. Check your internet and try again."));
    document.head.appendChild(s);
  });
}

async function billing<T = any>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("billing", { body });
  if (error) {
    let msg = error.message;
    try { const j = await (error as any).context?.json(); if (j?.error) msg = j.error; } catch { /* keep message */ }
    throw new Error(msg);
  }
  return data as T;
}

/** Pick a plan and pay with Razorpay (UPI Autopay, card, net banking). Renews automatically. */
export default function PlanPicker(props: { onClose: () => void; onPaid: () => void }) {
  // Google Play: plans are bought on the website, not inside the Android app
  if (isApp) return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Plans aren't available in the app</h3>
        <p className="muted">Plans can't be bought or changed in the Android app.</p>
        <button className="btn primary" onClick={props.onClose}>OK</button>
      </div>
    </div>
  );
  return <PlanPickerWeb {...props} />;
}

type Quote =
  | { kind: "current" | "pending"; message: string }
  | { kind: "new"; charge_now: number; recurring: number; starts_at: null }
  | { kind: "upgrade"; charge_now: number; recurring: number; starts_at: string; days_left: number }
  | { kind: "scheduled"; charge_now: 0; recurring: number; starts_at: string };
type Quotes = Record<Tier, Record<Cycle, Quote>>;

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const rupees = (paise: number) => inr(Math.round(paise / 100));
const per = (c: Cycle) => (c === "yearly" ? "year" : "month");

/** Button text for a plan, from the server's quote. */
function actionLabel(q: Quote | undefined, name: string, cycle: Cycle, sameTier: boolean, isCurrent: boolean): string {
  if (!q) return "…";
  if (isCurrent && q.kind === "scheduled") return `Set up auto-renew from ${day(q.starts_at)}`;
  if (isCurrent && (q.kind === "current" || q.kind === "pending")) return "Current plan";
  switch (q.kind) {
    case "current": return "Current plan";
    case "pending": return "Change already scheduled";
    case "new": return `Choose ${name}`;
    case "upgrade": return `Upgrade · pay ${rupees(q.charge_now)} today`;
    case "scheduled": return sameTier ? `Switch to ${cycle} from ${day(q.starts_at)}` : `Switch to ${name} on ${day(q.starts_at)}`;
  }
}

function PlanPickerWeb({ onClose, onPaid }: { onClose: () => void; onPaid: () => void }) {
  const { current, session } = useSession();
  const ws = current!;
  const [cycle, setCycle] = useState<Cycle>(ws.billing_cycle === "yearly" ? "yearly" : "monthly");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [ready, setReady] = useState<boolean | null>(null);
  const [quotes, setQuotes] = useState<Quotes | null>(null);
  const [confirming, setConfirming] = useState<Tier | null>(null);

  const paidActive = ws.plan === "active" && !!ws.paid_until && Date.parse(ws.paid_until) > Date.now();
  const currentTier = paidActive ? (ws.ai_tier ?? "pro") : null;
  const curName = PLANS.find((x) => x.tier === currentTier)?.name ?? "Pro";
  const renewing = !!ws.rzp_subscription_id && !["cancelling", "cancelled", "halted", "completed"].includes(ws.sub_status ?? "");

  const loadQuotes = () => billing<{ quotes: Quotes }>({ action: "quotes", workspace_id: ws.id })
    .then((r) => setQuotes(r.quotes), (e) => setError(e instanceof Error ? e.message : "Could not load prices"));
  useEffect(() => {
    billing<{ ready: boolean }>({ action: "status" }).then((s) => setReady(s.ready), () => setReady(false));
    loadQuotes();
  }, []);

  async function pay(tier: Tier) {
    const q = quotes?.[tier][cycle];
    if (!q || "message" in q) return;
    setError(""); setBusy(true);
    try {
      await loadCheckout();
      const { subscription_id, key_id } = await billing<{ subscription_id: string; key_id: string }>({
        action: "subscribe", workspace_id: ws.id, tier, cycle, expect: q.charge_now,
      });
      const plan = PLANS.find((p) => p.tier === tier)!;
      const description = q.kind === "upgrade" ? `Upgrade to ${plan.name}: ${rupees(q.charge_now)} today`
        : q.kind === "scheduled" ? `${plan.name} (${cycle}) from ${day(q.starts_at)}: nothing to pay today`
        : `${plan.name} plan · ${cycle}`;
      const rzp = new (window as any).Razorpay({
        key: key_id,
        subscription_id,
        name: "Leadnest CRM",
        description,
        image: `${location.origin}/icon-192.png`,
        prefill: { email: session?.user.email ?? "" },
        notes: { workspace: ws.name },
        theme: { color: "#FF3131" },
        handler: async (r: { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string }) => {
          try {
            const res = await billing<{ kind: string; paid_until: string | null; starts_at?: string }>({
              action: "verify", workspace_id: ws.id,
              payment_id: r.razorpay_payment_id, subscription_id: r.razorpay_subscription_id, signature: r.razorpay_signature,
            });
            setDone(
              res.kind === "upgrade" ? `Done! You're on ${plan.name} now. From ${day(res.paid_until!)} it renews at ${rupees(q.recurring)}/${per(cycle)}.`
              : res.kind === "scheduled" ? `Done! Your current plan continues until ${day(res.paid_until!)}, then ${plan.name} (${cycle}) starts at ${rupees(q.recurring)}/${per(cycle)}.`
              : `Payment successful. Your ${plan.name} plan is active until ${day(res.paid_until!)}.`,
            );
            onPaid();
          } catch (e) { setError(e instanceof Error ? e.message : "Could not confirm the payment"); }
          setBusy(false); setConfirming(null);
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rzp.on("payment.failed", (r: any) => { setError(r?.error?.description ?? "Payment failed. Please try again."); setBusy(false); });
      rzp.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
      loadQuotes(); // the price may have changed
    }
  }

  const confirmQ = confirming ? quotes?.[confirming][cycle] : null;
  const confirmPlan = PLANS.find((p) => p.tier === confirming);

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal card plans-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Choose a plan">
        <div className="row between">
          <h2>{paidActive ? "Change your plan" : "Choose your plan"}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {done ? <><div className="notice ok">{done}</div><button className="btn primary" onClick={onClose}>Close</button></> : confirmQ && confirmPlan && !("message" in confirmQ) ? (
          <div className="plan-confirm">
            <h3>{confirmQ.kind === "upgrade" ? `Upgrade to ${confirmPlan.name}` : confirmQ.kind === "scheduled" ? (confirming === currentTier && cycle === (ws.billing_cycle === "yearly" ? "yearly" : "monthly") ? `Auto-renew ${confirmPlan.name} (${cycle})` : `Switch to ${confirmPlan.name} (${cycle})`) : `${confirmPlan.name} plan (${cycle})`}</h3>
            <table className="plan-confirm-table"><tbody>
              <tr><td>Pay today</td><td><b>{rupees(confirmQ.charge_now)}</b></td></tr>
              {confirmQ.kind === "upgrade" && <tr><td colSpan={2} className="muted small">
                The price difference for the {confirmQ.days_left} days left on your {curName} plan. {confirmPlan.name} features start right away.
              </td></tr>}
              {confirmQ.kind === "scheduled" && <tr><td colSpan={2} className="muted small">
                You keep {curName} until {day(confirmQ.starts_at)}. Razorpay asks you to approve the new plan now; the first charge is on that date.
              </td></tr>}
              <tr><td>{confirmQ.starts_at ? `From ${day(confirmQ.starts_at)}` : "Then"}</td><td>{rupees(confirmQ.recurring)}/{per(cycle)}, renews automatically</td></tr>
            </tbody></table>
            {error && <div className="notice error small">{error}</div>}
            <div className="row gap wrap">
              <button className="btn primary" disabled={busy} onClick={() => pay(confirming!)}>
                {busy ? "Opening payment…" : confirmQ.charge_now > 0 ? `Pay ${rupees(confirmQ.charge_now)}` : "Confirm, nothing to pay today"}
              </button>
              <button className="btn ghost" disabled={busy} onClick={() => { setConfirming(null); setError(""); }}>Back</button>
            </div>
            <p className="muted small">Prices exclusive of GST. Cancel any time from Settings.</p>
          </div>
        ) : (
          <>
            <div className="cycle-toggle" role="tablist">
              <button className={cycle === "monthly" ? "on" : ""} onClick={() => setCycle("monthly")}>Monthly</button>
              <button className={cycle === "yearly" ? "on" : ""} onClick={() => setCycle("yearly")}>Yearly <span className="save">2 months free</span></button>
            </div>
            {ready === false && (
              <div className="notice warn small">Online payment is being set up. To subscribe now, <a href={contactLink(ws, "subscribe to a plan")} target="_blank" rel="noreferrer">message Leadnest on WhatsApp</a>.</div>
            )}
            {error && <div className="notice error small">{error}</div>}
            {paidActive && (
              <div className="notice small">
                You're on <b>{curName}</b>{ws.billing_cycle ? ` (${ws.billing_cycle})` : ""}, {renewing && !ws.pending_plan ? "renews" : "paid until"} {day(ws.paid_until!)}.
                {ws.pending_plan
                  ? <> Next: <b>{PLANS.find((x) => x.tier === ws.pending_plan!.tier)?.name} ({ws.pending_plan.cycle})</b> from {day(ws.pending_plan.starts_at)}. To pick something else, cancel that change in Settings first.</>
                  : <> Upgrades start now and you pay only the difference for the days left. Downgrades and billing changes start on {day(ws.paid_until!)}, with nothing to pay today.</>}
              </div>
            )}
            <div className="plans-grid">
              {PLANS.map((p) => {
                const price = cycle === "monthly" ? p.monthly : p.yearly;
                const q = quotes?.[p.tier][cycle];
                const blocked = !q || "message" in q;
                const isCurrent = currentTier === p.tier && (ws.billing_cycle === "yearly" ? "yearly" : "monthly") === cycle;
                return (
                  <div key={p.tier} className={`plan-card ${p.popular ? "popular" : ""} ${isCurrent ? "current" : ""}`}>
                    {isCurrent ? <span className="plan-badge current">Your plan</span> : p.popular && <span className="plan-badge">Most popular</span>}
                    <h3>{p.name}</h3>
                    <p className="muted small">{p.for}</p>
                    <div className="plan-price">{inr(price)}<span className="muted small">/{per(cycle)}</span></div>
                    <p className="muted small plan-sub">{cycle === "yearly" ? `= ${inr(Math.round(p.yearly / 12))}/month, billed yearly` : `or ${inr(p.yearly)}/year (2 months free)`}</p>
                    <ul>{p.features.map((f) => <li key={f}>✓ {f}</li>)}</ul>
                    <button className={`btn block ${p.popular && !blocked ? "primary" : ""}`} disabled={busy || ready === false || blocked}
                      title={q && "message" in q ? q.message : undefined}
                      onClick={() => { setError(""); setConfirming(p.tier); }}>
                      {actionLabel(q, p.name, cycle, currentTier === p.tier, isCurrent)}
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="muted small center">
              Prices exclusive of GST. Pay with UPI Autopay, card or net banking; renews automatically, cancel any time.
              Extra team member ₹299/month · AI top-up ₹299: <a href={contactLink(ws, "add seats or an AI top-up")} target="_blank" rel="noreferrer">ask on WhatsApp</a>.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export { billing };
