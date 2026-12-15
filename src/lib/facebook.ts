// Minimal loader for the Facebook JS SDK, used only for "Continue with Facebook".
declare global {
  interface Window { FB?: any; fbAsyncInit?: () => void }
}

const APP_ID = import.meta.env.VITE_META_APP_ID as string | undefined;
const VERSION = (import.meta.env.VITE_META_GRAPH_VERSION as string | undefined) || "v23.0";
// Facebook Login for Business (Business-type apps) uses a configuration instead of a scope list.
const CONFIG_ID = import.meta.env.VITE_META_CONFIG_ID as string | undefined;

export const metaConfigured = Boolean(APP_ID);

// ---------- Android app: Facebook login in the phone's browser ----------
export const APP_REDIRECT = "https://crm.leadnestmarketingco.com/fb-callback.html";
const STATE_KEY = "ln-fb-state";
export const FB_CODE_KEY = "ln-fb-code";

/** Opens Facebook's login in Chrome; Facebook returns to the app with a one-time code. */
export async function facebookLoginInBrowser(): Promise<void> {
  if (!APP_ID) throw new Error("VITE_META_APP_ID is not set");
  const state = crypto.randomUUID();
  localStorage.setItem(STATE_KEY, state);
  localStorage.removeItem(FB_CODE_KEY);
  const qs = new URLSearchParams({
    client_id: APP_ID, redirect_uri: APP_REDIRECT, state, response_type: "code",
    ...(CONFIG_ID ? { config_id: CONFIG_ID, override_default_response_type: "true" } : { scope: SCOPE, auth_type: "rerequest" }),
  });
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: `https://www.facebook.com/${VERSION}/dialog/oauth?${qs}`, presentationStyle: "popover" });
}

/** Called when Facebook sends the person back into the app. Returns the code if the state matches. */
export function takeFacebookCode(): string | null {
  try {
    const raw = localStorage.getItem(FB_CODE_KEY);
    if (!raw) return null;
    localStorage.removeItem(FB_CODE_KEY);
    const { code, state } = JSON.parse(raw);
    const expected = localStorage.getItem(STATE_KEY);
    localStorage.removeItem(STATE_KEY);
    return code && state && state === expected ? code : null;
  } catch { return null; }
}

// Permissions needed to subscribe a page to Lead Ads and read the leads.
const SCOPE = [
  "pages_show_list", "pages_read_engagement", "pages_manage_metadata",
  "pages_manage_ads", "leads_retrieval", "business_management",
].join(",");

let loading: Promise<any> | null = null;

function loadSdk(): Promise<any> {
  if (window.FB) return Promise.resolve(window.FB);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId: APP_ID, cookie: false, xfbml: false, version: VERSION });
      resolve(window.FB);
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.onerror = () => reject(new Error("Could not load Facebook. Check ad blockers and try again."));
    document.body.appendChild(s);
  });
  return loading;
}

/** Opens the Facebook login popup and resolves with a short-lived user token. */
export async function facebookLogin(): Promise<string> {
  if (!APP_ID) throw new Error("VITE_META_APP_ID is not set");
  const FB = await loadSdk();
  return new Promise((resolve, reject) => {
    FB.login((res: any) => {
      if (res.authResponse?.accessToken) resolve(res.authResponse.accessToken);
      else reject(new Error("Facebook login was cancelled"));
    }, CONFIG_ID
      ? { config_id: CONFIG_ID, response_type: "token", override_default_response_type: true }
      : { scope: SCOPE, return_scopes: true, auth_type: "rerequest" });
  });
}
