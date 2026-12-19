import { useEffect, useState } from "react";
import { useSession } from "../context/Session";
import { isDemo } from "../lib/supabase";
import { prettyPhone } from "../lib/phone";
import { WhatsAppNumberForm, loadAlertProfile } from "./WhatsAppAlertsCard";

const SNOOZE_KEY = "ln-wa-alert-prompt-snooze";
const SNOOZE_DAYS = 3;

function snoozed(uid: string): boolean {
  try { return Number(localStorage.getItem(`${SNOOZE_KEY}:${uid}`) ?? 0) > Date.now(); } catch { return false; }
}

/** After login: asks anyone without a WhatsApp alert number to add one (Skip hides it for 3 days). */
export default function WhatsAppAlertPrompt() {
  const { session } = useSession();
  const uid = session?.user.id;
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!uid || isDemo || snoozed(uid)) return;
    let alive = true;
    const t = setTimeout(async () => {
      const p = await loadAlertProfile(uid).catch(() => null);
      if (alive && p && !p.wa_alert_phone) setOpen(true);
    }, 1500);
    return () => { alive = false; clearTimeout(t); };
  }, [uid]);

  function skip() {
    try { localStorage.setItem(`${SNOOZE_KEY}:${uid}`, String(Date.now() + SNOOZE_DAYS * 864e5)); } catch { /* ignore */ }
    setOpen(false);
  }

  if (!open) return null;
  return (
    <div className="modal-backdrop">
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby="wa-prompt-title">
        {saved ? (
          <>
            <h2 id="wa-prompt-title" style={{ marginTop: 0 }}>You're all set ✅</h2>
            <p>New leads will reach you on WhatsApp at <b>{prettyPhone(saved)}</b> the moment they come in. You can change this any time in Settings.</p>
            <button className="btn primary block" onClick={() => setOpen(false)}>Done</button>
          </>
        ) : (
          <>
            <h2 id="wa-prompt-title" style={{ marginTop: 0 }}>Get new leads on WhatsApp</h2>
            <p className="muted small">Add your WhatsApp number and we'll message you from <b>Leadnest CRM</b> the moment a new lead arrives or is assigned to you, so you can call within 5 minutes.</p>
            <WhatsAppNumberForm saveLabel="Turn on WhatsApp alerts" onSaved={(phone) => setSaved(phone)} />
            <button type="button" className="link small" style={{ display: "block", margin: "10px auto 0" }} onClick={skip}>Skip for now</button>
          </>
        )}
      </div>
    </div>
  );
}
