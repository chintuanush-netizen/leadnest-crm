import { signOut } from "../lib/signout";
import { useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { useSession } from "../context/Session";
import { Logo } from "../components/Layout";

export default function Onboarding() {
  const { refresh, setCurrent, session } = useSession();
  // Phone sign-ups have no name yet
  const needsName = !session?.user.email && !session?.user.user_metadata?.full_name;
  const [yourName, setYourName] = useState("");
  const [name, setName] = useState("");
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    if (needsName && yourName.trim()) {
      await supabase.auth.updateUser({ data: { full_name: yourName.trim() } });
      await supabase.from("profiles").update({ full_name: yourName.trim() }).eq("id", session!.user.id);
    }
    const { data, error } = await supabase.rpc("create_workspace", { p_name: name });
    if (error) { setBusy(false); return setError(error.message); }
    const wsId = data as string;
    if (project.trim()) {
      await supabase.from("projects").insert({ workspace_id: wsId, name: project.trim() });
    }
    setCurrent(wsId);
    await refresh();
    setBusy(false);
  }

  return (
    <div className="center-screen">
      <form className="card narrow" onSubmit={submit}>
        <Logo />
        <h2>Set up your workspace</h2>
        <p className="muted">This is where all your leads will live. You can invite your sales team next.</p>
        {needsName && <label>Your name<input value={yourName} onChange={(e) => setYourName(e.target.value)} autoComplete="name" required /></label>}
        <label>Company name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your company name" required /></label>
        <label>First project <span className="muted">(optional)</span>
          <input value={project} onChange={(e) => setProject(e.target.value)} placeholder="Your first project" />
        </label>
        {error && <div className="notice error">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? "Creating…" : "Create workspace"}</button>
        <button type="button" className="link small" onClick={() => signOut()}>Sign out</button>
      </form>
    </div>
  );
}
