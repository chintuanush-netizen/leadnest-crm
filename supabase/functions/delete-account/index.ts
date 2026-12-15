// Permanent account deletion (Google Play requirement), for the signed-in user only.
//   { action: "preview" } -> what will be deleted
//   { action: "delete", confirm: "DELETE" } -> deletes it
// Workspaces the user OWNS are deleted with all their leads and team access;
// other workspaces simply lose this member. Active Razorpay subscriptions are cancelled first.
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, json } from "../_shared/leads.ts";
import { billingReady, logEvent, rzp } from "../_shared/billing.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);

  const body = await req.json().catch(() => ({}));
  const { data: memberships } = await admin.from("workspace_members")
    .select("workspace_id, role, workspaces(name, rzp_subscription_id, sub_status)").eq("user_id", user.id);
  const owned = (memberships ?? []).filter((m) => m.role === "owner");
  const others = (memberships ?? []).filter((m) => m.role !== "owner");

  const summary = await Promise.all(owned.map(async (m) => {
    const [{ count: leads }, { count: members }] = await Promise.all([
      admin.from("leads").select("id", { count: "exact", head: true }).eq("workspace_id", m.workspace_id),
      admin.from("workspace_members").select("user_id", { count: "exact", head: true }).eq("workspace_id", m.workspace_id),
    ]);
    return { id: m.workspace_id, name: (m.workspaces as any)?.name ?? "Workspace", leads: leads ?? 0, members: members ?? 1 };
  }));

  if (body.action === "preview") {
    return json({ email: user.email, owned: summary, member_of: others.map((m) => (m.workspaces as any)?.name ?? "Workspace") });
  }

  if (body.action !== "delete" || body.confirm !== "DELETE") return json({ error: "Type DELETE to confirm" }, 400);

  try {
    for (const m of owned) {
      const ws = m.workspaces as any;
      if (ws?.rzp_subscription_id && billingReady() && !["cancelled", "completed"].includes(ws.sub_status ?? "")) {
        await rzp("POST", `/subscriptions/${ws.rzp_subscription_id}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => {});
      }
      await logEvent(m.workspace_id, "account.deleted", null, null, { by: user.email, leads: summary.find((s) => s.id === m.workspace_id)?.leads });
      const { error } = await admin.from("workspaces").delete().eq("id", m.workspace_id);
      if (error) throw error;
    }
    const { error } = await admin.auth.admin.deleteUser(user.id); // profile + memberships cascade
    if (error) throw error;
    return json({ ok: true });
  } catch (e) {
    console.error("delete-account", user.id, e);
    return json({ error: "Could not delete the account. Please email contact@leadnestmarketingco.com." }, 500);
  }
});
