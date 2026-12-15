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

function PlanPickerWeb({ onClose, onPaid }: { onClose: () => void; onPaid: () => void }) {
  const { current, session } = useSession();
  const ws = current!;
  const [cycle, setCycle] = useState<Cycle>(ws.billing_cycle === "yearly" ? "yearly" : "monthly");
  const [busy, setBusy] = useState<Tier | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [ready, setReady] = useState<boolean | null>(null);
  const currentTier = ws.plan === "active" ? ws.ai_tier : null;
  // While a paid plan is running nothing can be bought here (upgrades go through Leadnest), so no one pays twice
  const daysLeft = ws.plan === "active" && ws.paid_until ? (Date.parse(ws.paid_until) - Date.now()) / 864e5 : 0;
  const renewing = !!ws.rzp_subscription_id && !["cancelling", "cancelled", "halted", "completed"].includes(ws.sub_status ?? "");
  const locked = daysLeft > 0 && (renewing || daysLeft > 7);

  useEffect(() => { billing<{ ready: boolean }>({ action: "status" }).then((s) => setReady(s.ready), () => setReady(false)); }, []);

  async function choose(tier: Tier) {
    setError(""); setBusy(tier);
    try {
      await loadCheckout();
      const { subscription_id, key_id } = await billing<{ subscription_id: string; key_id: string }>({ action: "subscribe", workspace_id: ws.id, tier, cycle });
      const plan = PLANS.find((p) => p.tier === tier)!;
      const rzp = new (window as any).Razorpay({
        key: key_id,
        subscription_id,
        name: "Leadnest CRM",
        description: `${plan.name} plan · ${cycle === "monthly" ? "monthly" : "yearly"}`,
        image: `${location.origin}/icon-192.png`,
        prefill: { email: session?.user.email ?? "" },
        notes: { workspace: ws.name },
        theme: { color: "#FF3131" },
        handler: async (r: { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string }) => {
          try {
            const res = await billing<{ paid_until: string }>({
              action: "verify", workspace_id: ws.id,
              payment_id: r.razorpay_payment_id, subscription_id: r.razorpay_subscription_id, signature: r.razorpay_signature,
            });
            setDone(`Payment successful. Your ${plan.name} plan is active until ${new Date(res.paid_until).toLocaleDateString("en-IN", { dateStyle: "medium" })}.`);
            onPaid();
          } catch (e) { setError(e instanceof Error ? e.message : "Could not confirm the payment"); }
          setBusy(null);
        },
        modal: { ondismiss: () => setBusy(null) },
      });
      rzp.on("payment.failed", (r: any) => { setError(r?.error?.description ?? "Payment failed. Please try again."); setBusy(null); });
      rzp.open();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(null);
    }
  }

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal card plans-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Choose a plan">
        <div className="row between">
          <h2>Choose your plan</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="cycle-toggle" role="tablist">
          <button className={cycle === "monthly" ? "on" : ""} onClick={() => setCycle("monthly")}>Monthly</button>
          <button className={cycle === "yearly" ? "on" : ""} onClick={() => setCycle("yearly")}>Yearly <span className="save">2 months free</span></button>
        </div>

        {done ? <div className="notice ok">{done}</div> : (
          <>
            {ready === false && (
              <div className="notice warn small">Online payment is being set up. To subscribe now, <a href={contactLink(ws, "subscribe to a plan")} target="_blank" rel="noreferrer">message Leadnest on WhatsApp</a>.</div>
            )}
            {error && <div className="notice error small">{error}</div>}
            {locked && (
              <div className="notice small">
                You're on the <b>{PLANS.find((x) => x.tier === currentTier)?.name ?? "Pro"}</b> plan{renewing ? ", renewing automatically" : ` until ${new Date(ws.paid_until!).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`}.
                {" "}To upgrade, <a href={contactLink(ws, "upgrade my plan")} target="_blank" rel="noreferrer">message Leadnest on WhatsApp</a> and we'll switch you without charging twice.
              </div>
            )}
            <div className="plans-grid">
              {PLANS.map((p) => {
                const price = cycle === "monthly" ? p.monthly : p.yearly;
                const isCurrent = currentTier === p.tier && daysLeft > 0;
                return (
                  <div key={p.tier} className={`plan-card ${p.popular ? "popular" : ""}`}>
                    {p.popular && <span className="plan-badge">Most popular</span>}
                    <h3>{p.name}</h3>
                    <p className="muted small">{p.for}</p>
                    <div className="plan-price">{inr(price)}<span className="muted small">/{cycle === "monthly" ? "month" : "year"}</span></div>
                    <p className="muted small plan-sub">{cycle === "yearly" ? `= ${inr(Math.round(p.yearly / 12))}/month, billed yearly` : `or ${inr(p.yearly)}/year (2 months free)`}</p>
                    <ul>{p.features.map((f) => <li key={f}>✓ {f}</li>)}</ul>
                    <button className={`btn block ${p.popular ? "primary" : ""}`} disabled={!!busy || ready === false || locked} onClick={() => choose(p.tier)}>
                      {isCurrent ? (locked ? "Current plan" : `Renew ${p.name}`) : busy === p.tier ? "Opening payment…" : locked ? (PLANS.findIndex((x) => x.tier === p.tier) > PLANS.findIndex((x) => x.tier === currentTier) ? "Upgrade via WhatsApp" : "Not available") : `Choose ${p.name}`}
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
