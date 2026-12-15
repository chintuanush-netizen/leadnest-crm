import { useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import type { Lead, Project } from "../lib/types";

function normalizePhone(raw: string): string | null {
  const s = raw.trim();
  const d = s.replace(/\D/g, "");
  if (!d) return null;
  if (s.startsWith("+")) return "+" + d;
  if (d.length === 10) return "+91" + d;
  if (d.length === 11 && d.startsWith("0")) return "+91" + d.slice(1);
  if (d.length === 12 && d.startsWith("91")) return "+" + d;
  return "+" + d;
}

/** Where a hand-added lead came from. Online ones are saved under the same source as automatic leads,
 *  so Overview and filters count them together (a 99acres lead typed in = a 99acres portal lead). */
const ORIGINS: { group: string; items: { label: string; source: string; detail: string }[] }[] = [
  { group: "Online", items: [
    { label: "Meta (Facebook / Instagram)", source: "meta", detail: "Added by hand" },
    { label: "Google Ads", source: "google", detail: "Added by hand" },
    { label: "Website / landing page", source: "website", detail: "Added by hand" },
    { label: "99acres", source: "portal", detail: "99acres" },
    { label: "MagicBricks", source: "portal", detail: "MagicBricks" },
    { label: "Housing.com", source: "portal", detail: "Housing.com" },
    { label: "NoBroker", source: "portal", detail: "NoBroker" },
    { label: "Square Yards", source: "portal", detail: "Square Yards" },
    { label: "WhatsApp", source: "whatsapp", detail: "Added by hand" },
  ] },
  { group: "Offline", items: [
    { label: "Phone call", source: "manual", detail: "Phone call" },
    { label: "Walk-in / site visit", source: "manual", detail: "Walk-in" },
    { label: "Referral", source: "manual", detail: "Referral" },
    { label: "Channel partner", source: "manual", detail: "Channel partner" },
    { label: "Hoarding / print / newspaper", source: "manual", detail: "Hoarding / print" },
    { label: "Event / expo", source: "manual", detail: "Event" },
    { label: "Other", source: "manual", detail: "Other" },
  ] },
];
const ALL_ORIGINS = ORIGINS.flatMap((g) => g.items);

interface Props { projects: Project[]; selfId: string; onClose: () => void; onCreated: (lead: Lead) => void }

export default function AddLeadModal({ projects, selfId, onClose, onCreated }: Props) {
  const { current, isAdmin } = useSession();
  const [f, setF] = useState({ name: "", phone: "", email: "", city: "", budget: "", message: "", project_id: "", origin: "", other: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!f.phone && !f.email) return setError("Add a phone number or email");
    const origin = ALL_ORIGINS.find((o) => o.label === f.origin);
    if (!origin) return setError("Choose where this lead came from");
    setBusy(true); setError("");
    const { data, error } = await supabase.from("leads").insert({
      workspace_id: current!.id,
      source: origin.source,
      source_detail: origin.label === "Other" && f.other.trim() ? f.other.trim().slice(0, 200) : origin.detail,
      name: f.name || null,
      phone: normalizePhone(f.phone),
      email: f.email ? f.email.toLowerCase() : null,
      city: f.city || null,
      budget: f.budget || null,
      message: f.message || null,
      project_id: f.project_id || null,
      // agents only see their own leads, so keep manual entries with them
      assigned_to: isAdmin ? null : selfId,
    }).select("*").single();
    setBusy(false);
    if (error) return setError(error.message);
    onCreated(data as Lead);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal card" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>Add a lead</h2>
        <div className="field-grid">
          <label>Name<input value={f.name} onChange={set("name")} autoFocus /></label>
          <label>Phone<input value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="98xxxxxxxx" /></label>
          <label>Email<input type="email" value={f.email} onChange={set("email")} /></label>
          <label>City<input value={f.city} onChange={set("city")} /></label>
          <label>Budget<input value={f.budget} onChange={set("budget")} placeholder="e.g. 80L to 1Cr" /></label>
          <label>Came from
            <select value={f.origin} onChange={set("origin")} required>
              <option value="" disabled>Choose…</option>
              {ORIGINS.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((o) => <option key={o.label}>{o.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {f.origin === "Other" && <label>Where from?<input value={f.other} onChange={set("other")} placeholder="e.g. Newspaper ad, YouTube" maxLength={200} /></label>}
          {projects.length > 0 && (
            <label>Project
              <select value={f.project_id} onChange={set("project_id")}>
                <option value="">—</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
        </div>
        <label>Notes<textarea rows={3} value={f.message} onChange={set("message")} /></label>
        {error && <div className="notice error">{error}</div>}
        <div className="row gap end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save lead"}</button>
        </div>
      </form>
    </div>
  );
}
