import type { LeadStatus } from "./types";

/** Statuses where nobody needs to follow up any more. */
export const CLOSED: LeadStatus[] = ["booked", "lost", "junk"];

const at = (daysAhead: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  d.setHours(h, m, 0, 0);
  return d;
};
const inHours = (h: number) => new Date(Date.now() + h * 3600_000);

export interface CallOutcome {
  key: string;
  label: string;
  /** New status, or a function of the current one (null keeps it). */
  status?: (current: LeadStatus) => LeadStatus | null;
  /** Next follow-up time; null clears it. "ask" means the user picks a time. */
  followUp: (() => Date) | null | "ask";
  hint: string;
  tone?: "good" | "bad";
}

const touched = (s: LeadStatus): LeadStatus | null => (s === "new" ? "contacted" : null);

export const CALL_OUTCOMES: CallOutcome[] = [
  { key: "no_answer", label: "Not picked", followUp: () => inHours(3), hint: "Try again in 3 hours" },
  { key: "call_later", label: "Call back later", status: touched, followUp: () => at(1, 11), hint: "Follow up tomorrow 11 AM" },
  { key: "interested", label: "Interested", status: touched, followUp: () => at(1, 11), hint: "Contacted · follow up tomorrow 11 AM", tone: "good" },
  { key: "visit", label: "Site visit booked", status: () => "site_visit_scheduled", followUp: "ask", hint: "Pick the visit date & time", tone: "good" },
  { key: "not_interested", label: "Not interested", status: () => "lost", followUp: null, hint: "Marks the lead Lost", tone: "bad" },
  { key: "wrong", label: "Wrong number / junk", status: () => "junk", followUp: null, hint: "Marks the lead Junk", tone: "bad" },
];

export const outcomeLabel = (key: unknown) => CALL_OUTCOMES.find((o) => o.key === key)?.label ?? String(key ?? "");

export type Bucket = "overdue" | "today" | "tomorrow" | "later";
export const BUCKETS: { key: Bucket; label: string }[] = [
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Today" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "later", label: "Upcoming" },
];

export function bucketOf(iso: string, now = new Date()): Bucket {
  const t = new Date(iso).getTime();
  if (t < now.getTime()) return "overdue";
  const endToday = new Date(now); endToday.setHours(23, 59, 59, 999);
  if (t <= endToday.getTime()) return "today";
  const endTomorrow = new Date(endToday.getTime() + 86400_000);
  return t <= endTomorrow.getTime() ? "tomorrow" : "later";
}

/** "in 2h", "45m overdue", "Tue 11:00 AM" */
export function dueLabel(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const span = abs < 3600_000 ? `${Math.max(1, Math.round(abs / 60_000))}m`
    : abs < 86400_000 ? `${Math.round(abs / 3600_000)}h` : `${Math.round(abs / 86400_000)}d`;
  if (diff < 0) return `${span} overdue`;
  if (diff < 86400_000) return `in ${span}`;
  return new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d; };

/** Tell the sidebar badge to refresh after a follow-up changes. */
export const pingFollowUps = () => window.dispatchEvent(new Event("followups-changed"));
