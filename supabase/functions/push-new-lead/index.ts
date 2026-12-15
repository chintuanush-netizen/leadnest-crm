// Sends an Android push (Firebase Cloud Messaging HTTP v1) when a lead arrives or is assigned.
// Called only by the database (x-cron-secret). Secret: FCM_SERVICE_ACCOUNT = the Firebase service-account JSON.
import { admin, json } from "../_shared/leads.ts";

const SOURCE: Record<string, string> = { meta: "Meta", google: "Google Ads", whatsapp: "WhatsApp", website: "Website", portal: "Portal", manual: "Added by hand" };

let cached: { token: string; exp: number; project: string } | null = null;

const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b as ArrayBuffer);
  let s = ""; bytes.forEach((x) => (s += String.fromCharCode(x)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** OAuth access token for FCM from the service account (signed JWT, cached ~55 min). */
async function accessToken(): Promise<{ token: string; project: string } | null> {
  if (cached && cached.exp > Date.now() + 60_000) return cached;
  const raw = Deno.env.get("FCM_SERVICE_ACCOUNT");
  if (!raw) return null;
  const sa = JSON.parse(raw) as { client_email: string; private_key: string; project_id: string };
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error("Google auth failed: " + JSON.stringify(j).slice(0, 200));
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000, project: sa.project_id };
  return cached;
}

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!ok) return json({ error: "Not allowed" }, 401);

  const { lead_id, kind = "new", actor = null } = await req.json().catch(() => ({}));
  if (!lead_id) return json({ error: "lead_id required" }, 400);

  let auth;
  try { auth = await accessToken(); } catch (e) { console.error(e); return json({ error: "fcm auth" }, 500); }
  if (!auth) return json({ skipped: "FCM_SERVICE_ACCOUNT not set" });

  const { data: lead } = await admin.from("leads")
    .select("id, workspace_id, name, phone, source, source_detail, assigned_to, duplicate_of, project_id, projects(name)")
    .eq("id", lead_id).maybeSingle();
  if (!lead) return json({ skipped: "lead not found" });

  // Who should hear about it: the assigned person, else the owners/admins
  let users: string[];
  if (lead.assigned_to) users = [lead.assigned_to];
  else {
    const { data: m } = await admin.from("workspace_members").select("user_id")
      .eq("workspace_id", lead.workspace_id).in("role", ["owner", "admin"]);
    users = (m ?? []).map((x) => x.user_id);
  }
  users = users.filter((u) => u && u !== actor);
  if (!users.length) return json({ sent: 0 });

  const { data: prefs } = await admin.from("profiles").select("id").in("id", users).eq("push_new_leads", true);
  const allowed = (prefs ?? []).map((p) => p.id);
  if (!allowed.length) return json({ sent: 0 });
  const { data: tokens } = await admin.from("push_tokens").select("token").in("user_id", allowed);
  if (!tokens?.length) return json({ sent: 0 });

  const who = lead.name || "Unknown";
  const title = kind === "assigned" ? `Lead assigned to you: ${who}` : `${lead.duplicate_of ? "Repeat enquiry" : "New lead"}: ${who}`;
  const project = (lead.projects as any)?.name;
  const body = [SOURCE[lead.source] ?? lead.source, lead.source_detail, project].filter(Boolean).join(" · ") || "Tap to call now";

  let sent = 0, removed = 0;
  await Promise.all(tokens.map(async ({ token }) => {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${auth!.project}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth!.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: title.slice(0, 120), body: body.slice(0, 200) },
          data: { lead_id: lead.id, kind },
          android: { priority: "HIGH", notification: { channel_id: "new_leads", tag: lead.id, notification_priority: "PRIORITY_HIGH", default_sound: true } },
        },
      }),
    });
    if (r.ok) { sent++; return; }
    const err = await r.text();
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(err)) {
      await admin.from("push_tokens").delete().eq("token", token); removed++;
    } else console.error("fcm send", r.status, err.slice(0, 300));
  }));
  return json({ sent, removed });
});
