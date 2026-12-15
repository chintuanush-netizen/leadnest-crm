import { useState } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import PhoneOtp from "./PhoneOtp";
import { prettyPhone } from "../lib/phone";

/** Add or change the verified mobile number used for OTP sign-in. */
export default function MobileNumberCard() {
  const { session } = useSession();
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState("");
  const phone = session?.user.phone;

  return (
    <section className="card" id="mobile">
      <h2>Mobile number</h2>
      <p className="muted small">Sign in with a one-time code sent on WhatsApp, and let your team invite you by mobile number.</p>
      {done && <div className="notice ok small">{done}</div>}
      {editing ? (
        <PhoneOtp mode="change" submitLabel="Send OTP" onCancel={() => setEditing(false)}
          onDone={async () => {
            await supabase.auth.refreshSession();
            setEditing(false);
            setDone("Mobile number verified. You can now sign in with an OTP.");
          }} />
      ) : (
        <div className="row between wrap gap">
          <span>{phone ? <b>{prettyPhone(phone)}</b> : <span className="muted">Not added yet</span>}</span>
          <button className="btn small" onClick={() => { setDone(""); setEditing(true); }}>{phone ? "Change" : "Add mobile number"}</button>
        </div>
      )}
    </section>
  );
}
