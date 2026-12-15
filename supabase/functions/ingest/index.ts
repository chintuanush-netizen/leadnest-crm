// Universal lead webhook: landing pages, website forms, property portals,
// Zapier / Pabbly / Make, Elementor, WordPress, Webflow, etc.
//
//   POST {SUPABASE_URL}/functions/v1/ingest?token=<integration token>
//
// Accepts JSON (object or array), form-urlencoded or multipart.
// Plain HTML forms can pass a hidden "_redirect" field to land on a thank-you page.
import { corsHeaders, insertLead, integrationByToken, json, pickFields, recentCount } from "../_shared/leads.ts";

type Payload = Record<string, unknown>;

const MAX_BODY = 256 * 1024;   // 256 KB per request
const MAX_BATCH = 100;         // leads per request
const PER_MINUTE = 60;         // leads per source per minute
const PER_HOUR = 1000;         // leads per source per hour

function flatten(obj: unknown, out: Payload = {}): Payload {
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Payload)) {
      if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, out);
      else if (!(k in out)) out[k] = Array.isArray(v) ? v.join(", ") : v;
    }
  }
  return out;
}

async function readPayloads(req: Request): Promise<Payload[]> {
  const url = new URL(req.url);
  const base: Payload = {};
  url.searchParams.forEach((v, k) => { if (k !== "token") base[k] = v; });
  if (req.method === "GET") return [base];

  const ct = req.headers.get("content-type") ?? "";
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Error("too_large");
  let parsed: unknown = null;

  if (ct.includes("application/x-www-form-urlencoded")) {
    parsed = Object.fromEntries(new URLSearchParams(text));
  } else if (ct.includes("multipart/form-data")) {
    const fd = await new Response(text, { headers: { "content-type": ct } }).formData();
    const o: Payload = {};
    fd.forEach((v, k) => { o[k] = typeof v === "string" ? v : ""; });
    parsed = o;
  } else {
    try { parsed = JSON.parse(text); } catch { parsed = Object.fromEntries(new URLSearchParams(text)); }
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((p) => ({ ...base, ...flatten(p) }));
}

// Thank-you redirects only go back to the site that sent the form (same host as Origin/Referer).
function safeRedirect(target: string, req: Request): boolean {
  if (target.length > 2000) return false;
  let t: URL;
  try { t = new URL(target); } catch { return false; }
  if (!/^https?:$/.test(t.protocol) || t.username || t.password) return false;
  const from = req.headers.get("origin") ?? req.headers.get("referer");
  if (!from) return true; // server-to-server posts have no origin; harmless
  try { return new URL(from).hostname.replace(/^www\./, "") === t.hostname.replace(/^www\./, ""); }
  catch { return false; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? url.pathname.split("/").pop() ?? null;
  const integ = await integrationByToken(token, ["webhook", "portal"]);
  if (!integ) return json({ ok: false, error: "Unknown or missing token" }, 401);
  if (!integ.active) return json({ ok: false, error: "This source is paused" }, 403);

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return json({ ok: false, error: "Request too large" }, 413);

  let payloads: Payload[];
  try { payloads = await readPayloads(req); }
  catch (e) {
    if ((e as Error).message === "too_large") return json({ ok: false, error: "Request too large" }, 413);
    return json({ ok: false, error: "Could not read request body" }, 400);
  }
  if (payloads.length > MAX_BATCH) {
    return json({ ok: false, error: `Send at most ${MAX_BATCH} leads per request` }, 413);
  }

  // Flood protection: per-source limits (a real form never comes close)
  const [lastMin, lastHour] = await Promise.all([
    recentCount(integ.id, 60), recentCount(integ.id, 3600),
  ]);
  if (lastMin + payloads.length > PER_MINUTE || lastHour + payloads.length > PER_HOUR) {
    console.warn("ingest rate limit", integ.id, lastMin, lastHour);
    return new Response(JSON.stringify({ ok: false, error: "Too many leads from this source right now. Try again in a minute." }),
      { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": "60" } });
  }

  const redirect = typeof payloads[0]?._redirect === "string" ? String(payloads[0]._redirect) : null;
  const results = [];

  for (const raw of payloads) {
    // honeypot fields: bots fill them, people don't
    if (raw._gotcha || raw._honeypot) { results.push({ ok: true, skipped: "spam" }); continue; }

    const f = pickFields(raw);
    if (!f.phone && !f.email) {
      results.push({ ok: false, error: "A phone number or email is required" });
      continue;
    }
    try {
      const r = await insertLead(integ, {
        source: integ.type === "portal" ? "portal" : "website",
        source_detail: f.source_detail ?? integ.name,
        external_id: f.external_id,
        name: f.name, phone: f.phone, email: f.email, city: f.city,
        budget: f.budget, message: f.message, project_name: f.project_name,
        extra: f.extra, utm: f.utm,
      });
      results.push({ ok: true, lead_id: r.id, duplicate: r.duplicate });
    } catch (e) {
      console.error("ingest insert failed", e);
      results.push({ ok: false, error: "Could not save lead" });
    }
  }

  if (redirect && safeRedirect(redirect, req)) {
    return new Response(null, { status: 303, headers: { ...corsHeaders, Location: redirect } });
  }
  const allFailed = results.every((r) => !r.ok);
  return json(results.length === 1 ? results[0] : { ok: !allFailed, results }, allFailed ? 422 : 200);
});
