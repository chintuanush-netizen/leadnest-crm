// Called from the client portal after "Continue with Facebook".
// Requires the signed-in user's Supabase JWT (deploy WITH jwt verification).
//
//   { action: "list_pages",   workspace_id, user_token }
//   { action: "connect_page", workspace_id, user_token, page_id, project_id? }
//   { action: "exchange_code", workspace_id, code }   (Android app: Facebook login in the browser)
import { createClient } from "npm:@supabase/supabase-js@2";
import { admin, corsHeaders, GRAPH, json } from "../_shared/leads.ts";

interface Page { id: string; name: string; access_token: string }

// Must match the "Valid OAuth Redirect URI" in the Meta app (Facebook Login for Business settings)
const APP_REDIRECT = "https://crm.leadnestmarketingco.com/fb-callback.html";

const REQUIRED_PERMS = ["leads_retrieval", "pages_manage_metadata", "pages_read_engagement", "pages_show_list", "pages_manage_ads"];

async function longLivedUserToken(shortToken: string): Promise<string> {
  const qs = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: Deno.env.get("META_APP_ID")!,
    client_secret: Deno.env.get("META_APP_SECRET")!,
    fb_exchange_token: shortToken,
  });
  const r = await fetch(`${GRAPH}/oauth/access_token?${qs}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.access_token;
}

async function listPages(userToken: string): Promise<Page[]> {
  const pages: Page[] = [];
  let next: string | null = `${GRAPH}/me/accounts?fields=id,name,access_token&limit=100&access_token=${userToken}`;
  while (next) {
    const r: Response = await fetch(next);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    pages.push(...(j.data ?? []));
    next = j.paging?.next ?? null;
  }
  return pages;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  // Who is calling?
  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return json({ error: "Not signed in" }, 401);

  const body = await req.json().catch(() => ({}));
  const { action, workspace_id, page_id, project_id } = body;
  let { user_token } = body;
  if (!workspace_id) return json({ error: "workspace_id is required" }, 400);

  const { data: member } = await admin.from("workspace_members").select("role")
    .eq("workspace_id", workspace_id).eq("user_id", user.id).maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) {
    return json({ error: "Only workspace admins can connect Facebook pages" }, 403);
  }

  // Android app: Facebook login happened in the browser and sent back a one-time code
  if (action === "exchange_code") {
    if (!body.code) return json({ error: "code is required" }, 400);
    const qs = new URLSearchParams({
      client_id: Deno.env.get("META_APP_ID")!, client_secret: Deno.env.get("META_APP_SECRET")!,
      redirect_uri: APP_REDIRECT, code: String(body.code),
    });
    const r = await fetch(`${GRAPH}/oauth/access_token?${qs}`);
    const j = await r.json();
    if (j.error || !j.access_token) return json({ error: j.error?.message ?? "Facebook login failed. Please try again." }, 400);
    return json({ user_token: j.access_token });
  }
  if (!user_token) return json({ error: "user_token is required" }, 400);

  try {
    const longToken = await longLivedUserToken(user_token);

    // Which permissions did Facebook actually grant? Lead Ads delivery fails silently without these.
    const pr = await fetch(`${GRAPH}/me/permissions?access_token=${longToken}`);
    const pj = await pr.json();
    const granted: string[] = (pj.data ?? []).filter((p: any) => p.status === "granted").map((p: any) => p.permission);
    const missing = REQUIRED_PERMS.filter((p) => !granted.includes(p));
    if (missing.length) {
      return json({
        error: `Facebook did not grant: ${missing.join(", ")}. Add these to the Facebook Login for Business configuration (and to the app's use case permissions), then connect again.`,
        granted, missing,
      }, 400);
    }

    const pages = await listPages(longToken);

    if (action === "list_pages") {
      return json({ pages: pages.map((p) => ({ id: p.id, name: p.name })) });
    }

    if (action === "connect_page") {
      const page = pages.find((p) => p.id === String(page_id));
      if (!page) return json({ error: "You don't manage that page" }, 404);

      // Subscribe our app to this page's leadgen events
      const sub = await fetch(`${GRAPH}/${page.id}/subscribed_apps`, {
        method: "POST",
        body: new URLSearchParams({ subscribed_fields: "leadgen", access_token: page.access_token }),
      });
      const sj = await sub.json();
      if (!sj.success) throw new Error(sj.error?.message ?? "Could not subscribe the page");

      const { data: existing } = await admin.from("integrations").select("id, workspace_id")
        .eq("type", "meta").eq("external_id", page.id).maybeSingle();
      if (existing && existing.workspace_id !== workspace_id) {
        return json({ error: "This page is already connected to another workspace" }, 409);
      }

      let integrationId = existing?.id as string | undefined;
      if (integrationId) {
        await admin.from("integrations")
          .update({ name: page.name, active: true, project_id: project_id ?? null, settings: { connected_by: user.email, granted } })
          .eq("id", integrationId);
      } else {
        const { data: created, error } = await admin.from("integrations").insert({
          workspace_id, type: "meta", name: page.name, external_id: page.id,
          project_id: project_id ?? null, settings: { connected_by: user.email, granted },
        }).select("id").single();
        if (error) throw error;
        integrationId = created.id;
      }

      // Page tokens derived from a long-lived user token don't expire.
      await admin.from("integration_secrets").upsert({
        integration_id: integrationId,
        data: { page_access_token: page.access_token },
        updated_at: new Date().toISOString(),
      });

      return json({ ok: true, integration_id: integrationId, page: { id: page.id, name: page.name } });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : "Facebook request failed" }, 502);
  }
});
