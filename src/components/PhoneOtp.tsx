import { useEffect, useRef, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { e164, otpError, prettyPhone, tenDigits } from "../lib/phone";

/**
 * Mobile number → WhatsApp code.
 * mode "signin": signs in (or creates an account) with the number.
 * mode "change": adds / changes the verified number on the signed-in account.
 */
export default function PhoneOtp({ mode, onDone, onCancel, submitLabel }: {
  mode: "signin" | "change"; onDone?: () => void; onCancel?: () => void; submitLabel?: string;
}) {
  const [num, setNum] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => { if (sentTo) codeRef.current?.focus(); }, [sentTo]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const ten = tenDigits(sentTo ?? num);
    if (!ten) return setError("Enter a 10-digit Indian mobile number");
    setBusy(true); setError("");
    const phone = e164(ten);
    const { error } = mode === "signin"
      ? await supabase.auth.signInWithOtp({ phone, options: { channel: "sms" } })
      : await supabase.auth.updateUser({ phone });
    setBusy(false);
    if (error) return setError(otpError(error.message));
    setSentTo(phone); setCode(""); setWait(30);
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!sentTo) return;
    const token = code.replace(/\D/g, "");
    if (token.length !== 6) return setError("Enter the 6-digit code from WhatsApp");
    setBusy(true); setError("");
    const { error } = await supabase.auth.verifyOtp({ phone: sentTo, token, type: mode === "signin" ? "sms" : "phone_change" });
    setBusy(false);
    if (error) return setError(otpError(error.message));
    onDone?.();
  }

  if (!sentTo) {
    return (
      <form className="phone-otp" onSubmit={send}>
        <label>Mobile number
          <div className="phone-input">
            <span className="cc">+91</span>
            <input value={num} onChange={(e) => setNum(e.target.value)} inputMode="numeric" autoComplete="tel-national"
              placeholder="98765 43210" maxLength={14} autoFocus={mode === "change"} required />
          </div>
        </label>
        {error && <div className="notice error small">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? "Sending…" : submitLabel ?? "Send OTP"}</button>
        {onCancel && <button type="button" className="btn ghost block" onClick={onCancel}>Cancel</button>}
      </form>
    );
  }
  return (
    <form className="phone-otp" onSubmit={verify}>
      <p className="small">We sent a 6-digit code on WhatsApp to <b>{prettyPhone(sentTo)}</b>.{" "}
        <button type="button" className="link small" onClick={() => { setSentTo(null); setError(""); }}>Change number</button></p>
      <label>Code
        <input ref={codeRef} className="otp-input" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" required />
      </label>
      {error && <div className="notice error small">{error}</div>}
      <button className="btn primary block" disabled={busy || code.length !== 6}>{busy ? "Checking…" : mode === "signin" ? "Verify and continue" : "Verify number"}</button>
      <button type="button" className="btn ghost block" disabled={busy || wait > 0} onClick={() => send()}>
        {wait > 0 ? `Resend code in ${wait}s` : "Resend code"}
      </button>
      {onCancel && <button type="button" className="link small" onClick={onCancel}>Cancel</button>}
    </form>
  );
}
