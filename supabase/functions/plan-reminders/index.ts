// Daily reminder emails before a trial or plan ends, with a "Pay now" link to the website.
// Sent by email (outside the Android app), as Google Play's payments policy allows.
// Called by pg_cron with x-cron-secret.  Body { dry: true } = list what would be sent, send nothing.
// Secrets: SMTP_PASSWORD (mailbox noreply@leadnestmarketingco.com); optional SMTP_HOST, SMTP_USER.
import nodemailer from "npm:nodemailer@6.9.16";
import { admin, json } from "../_shared/leads.ts";

const SITE = "https://crm.leadnestmarketingco.com";
const SUPPORT = "contact@leadnestmarketingco.com";
const DAY = 864e5;
const IST = 5.5 * 3600e3;
const istDate = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const fmt = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

type Kind = "d3" | "d1" | "d0" | "ended";
const KIND_BY_DAYS: Record<number, Kind> = { 3: "d3", 1: "d1", 0: "d0", [-1]: "ended" };

function copy(kind: Kind, trial: boolean, ws: string, end: string) {
  const what = trial ? "free trial" : "Leadnest CRM plan";
  const subject = {
    d3: `Your ${what} for ${ws} ends in 3 days`,
    d1: `Your ${what} for ${ws} ends tomorrow`,
    d0: `Your ${what} for ${ws} ends today`,
    ended: `Your ${what} for ${ws} has ended`,
  }[kind];
  const lead = kind === "ended"
    ? `Your ${what} ended on ${fmt(end)}. Your team can't open leads until a plan is chosen, but don't worry: every lead source keeps collecting new enquiries, and nothing is lost.`
    : `Your ${what} ends on <b>${fmt(end)}</b>. Choose a plan to keep your team working without a break. It takes a minute with UPI or card.`;
  return { subject, lead };
}

function html(name: string, ws: string, kind: Kind, trial: boolean, end: string) {
  const { lead } = copy(kind, trial, ws, end);
  const pay = `${SITE}/settings?plans=1`;
  const mail = `mailto:${SUPPORT}?subject=${encodeURIComponent(`Leadnest CRM plan question (${ws})`)}`;
  return `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;border:1px solid #e9e9ec">
<tr><td style="padding:26px 30px 6px"><img src="${SITE}/icon-192.png" width="40" height="40" alt="Leadnest" style="display:block;border-radius:8px"></td></tr>
<tr><td style="padding:10px 30px 0"><h1 style="font-size:20px;margin:0 0 12px">Hi ${esc(name)},</h1>
<p style="font-size:15px;line-height:1.6;margin:0 0 20px;color:#3f3f46">${lead}</p>
<p style="margin:0 0 22px"><a href="${pay}" style="background:#e5383b;color:#ffffff;text-decoration:none;font-weight:bold;padding:13px 24px;border-radius:9px;display:inline-block">Choose a plan</a></p>
<p style="font-size:13.5px;line-height:1.6;color:#71717a;margin:0 0 6px">Plans from ₹999/month (Starter), ₹2,999/month (Pro) or ₹9,999/month (Business). Yearly plans get 2 months free.</p>
<p style="font-size:13.5px;line-height:1.6;color:#71717a;margin:0 0 24px">Questions? Email us at <a href="${mail}" style="color:#e5383b">${SUPPORT}</a>.</p></td></tr>
<tr><td style="padding:16px 30px 24px;border-top:1px solid #f0f0f2;font-size:12px;color:#a1a1aa">Workspace: ${esc(ws)} · Leadnest Marketing Co. (OPC) Pvt. Ltd., Hyderabad</td></tr>
</table></td></tr></table></body></html>`;
}

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!ok) return json({ error: "Not allowed" }, 401);
  const { dry = false, verify = false } = await req.json().catch(() => ({}));

  const pass = Deno.env.get("SMTP_PASSWORD");
  if (!pass && !dry) return json({ skipped: "SMTP_PASSWORD not set" });

  // { verify: true }: log in to the mailbox and report, without sending anything
  if (verify) {
    const t = nodemailer.createTransport({
      host: Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com", port: 465, secure: true,
      auth: { user: Deno.env.get("SMTP_USER") ?? "noreply@leadnestmarketingco.com", pass: pass! },
    });
    try { await t.verify(); return json({ smtp: "ok" }); }
    catch (e) { return json({ smtp: "failed", error: String((e as Error).message ?? e).slice(0, 200) }, 500); }
    finally { t.close(); }
  }

  const today = istDate(Date.now());
  const { data: wss } = await admin.from("workspaces")
    .select("id, name, plan, trial_ends_at, paid_until, rzp_subscription_id, sub_status, pending_plan").in("plan", ["trial", "active"]);

  const jobs: { ws: string; wsName: string; kind: Kind; trial: boolean; end: string; to: { email: string; name: string }[] }[] = [];
  for (const w of wss ?? []) {
    const trial = w.plan === "trial";
    // Auto-renewing subscriptions are charged by Razorpay; no reminder needed
    if (!trial && w.pending_plan) continue; // next plan already paid for
    if (!trial && w.rzp_subscription_id && !["cancelling", "cancelled", "halted", "completed", "pending"].includes(w.sub_status ?? "")) continue;
    const endIso = trial ? w.trial_ends_at : w.paid_until;
    if (!endIso) continue;
    const end = istDate(Date.parse(endIso));
    const kind = KIND_BY_DAYS[daysBetween(today, end)];
    if (!kind) continue;
    const { data: m } = await admin.from("workspace_members").select("profiles(email, full_name)")
      .eq("workspace_id", w.id).in("role", ["owner", "admin"]);
    const to = (m ?? []).map((x: any) => ({ email: x.profiles?.email, name: x.profiles?.full_name || "there" })).filter((x) => x.email);
    if (to.length) jobs.push({ ws: w.id, wsName: w.name, kind, trial, end, to });
  }
  if (dry) return json({ today, would_send: jobs.map((j) => ({ workspace: j.wsName, kind: j.kind, end: j.end, to: j.to.map((t) => t.email) })) });
  if (!jobs.length) return json({ sent: 0 });

  const client = nodemailer.createTransport({
    host: Deno.env.get("SMTP_HOST") ?? "smtp.hostinger.com", port: 465, secure: true,
    auth: { user: Deno.env.get("SMTP_USER") ?? "noreply@leadnestmarketingco.com", pass: pass! },
  });
  let sent = 0;
  try {
    for (const j of jobs) {
      // claim it first so a retry never sends twice
      const { data: claimed } = await admin.from("plan_reminders")
        .upsert({ workspace_id: j.ws, kind: j.kind, end_date: j.end, recipients: j.to.map((t) => t.email) },
          { onConflict: "workspace_id,kind,end_date", ignoreDuplicates: true }).select("workspace_id");
      if (!claimed?.length) continue;
      for (const t of j.to) {
        try {
          await client.sendMail({
            from: "Leadnest CRM <noreply@leadnestmarketingco.com>", replyTo: SUPPORT, to: t.email,
            subject: copy(j.kind, j.trial, j.wsName, j.end).subject,
            text: `Hi ${t.name}, choose a plan at ${SITE}/settings?plans=1`,
            html: html(t.name, j.wsName, j.kind, j.trial, j.end),
          });
          sent++;
        } catch (e) { console.error("reminder send", t.email, e); }
      }
    }
  } finally { client.close(); }
  return json({ sent });
});
