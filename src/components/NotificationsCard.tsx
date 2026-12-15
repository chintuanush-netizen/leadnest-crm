import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import { isApp, pushCapable } from "../lib/native";

/** Per-person switch for new-lead alerts on their phone (Android app). */
export default function NotificationsCard() {
  const { session } = useSession();
  const uid = session!.user.id;
  const [on, setOn] = useState<boolean | null>(null);
  const [phones, setPhones] = useState(0);

  useEffect(() => {
    supabase.from("profiles").select("push_new_leads").eq("id", uid).maybeSingle()
      .then(({ data }) => setOn((data as any)?.push_new_leads ?? true));
    supabase.from("push_tokens").select("token", { count: "exact", head: true }).eq("user_id", uid)
      .then(({ count }) => setPhones(count ?? 0));
  }, [uid]);

  async function toggle() {
    const next = !on;
    setOn(next);
    const { error } = await supabase.from("profiles").update({ push_new_leads: next }).eq("id", uid);
    if (error) setOn(!next);
  }

  if (on === null) return null;
  return (
    <section className="card">
      <h3>Phone notifications</h3>
      <label className="check">
        <input type="checkbox" checked={on} onChange={toggle} />
        <span><b>Alert me when a new lead arrives or is assigned to me</b><br />
          <span className="muted small">
            {phones ? `On ${phones} phone${phones === 1 ? "" : "s"} with the Leadnest CRM app. ` : ""}
            {isApp && !pushCapable ? "Update the app to the latest version to get alerts. " : ""}
            {!isApp && !phones ? "Install the Leadnest CRM Android app and sign in to get alerts on your phone, even when it's locked." : ""}
          </span>
        </span>
      </label>
    </section>
  );
}
