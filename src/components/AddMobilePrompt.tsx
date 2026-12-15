import { useState } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../context/Session";
import { PHONE_LOGIN } from "../lib/phone";

const KEY = "ln-mobile-prompt-hidden";

/** Asks users who signed up with email to add a verified mobile number. */
export default function AddMobilePrompt() {
  const { session } = useSession();
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } });
  if (!PHONE_LOGIN || !session || session.user.phone || hidden) return null;
  return (
    <section className="card mobile-prompt">
      <div>
        <b>Add your mobile number</b>
        <div className="muted small">Sign in with an OTP instead of a password, and let your team invite you by mobile.</div>
      </div>
      <div className="row gap">
        <Link className="btn small primary" to="/settings#mobile">Add mobile</Link>
        <button className="link small" onClick={() => { try { localStorage.setItem(KEY, "1"); } catch { /* ignore */ } setHidden(true); }}>Later</button>
      </div>
    </section>
  );
}
