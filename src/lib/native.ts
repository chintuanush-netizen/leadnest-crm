// Android app (Capacitor) helpers. Everything here is a no-op in a normal browser.
import { Capacitor } from "@capacitor/core";

export const isApp = Capacitor.isNativePlatform();

/** Back button, status bar, splash. Called once at startup. */
export async function initNative() {
  if (!isApp) return;
  document.documentElement.classList.add("in-app");
  // the app never zooms (a zoomed page slides left and right)
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover");
  const [{ App }, { SplashScreen }] = await Promise.all([import("@capacitor/app"), import("@capacitor/splash-screen")]);
  App.addListener("backButton", ({ canGoBack }) => {
    // close an open drawer/modal first, like the Escape key
    const open = document.querySelector(".modal-backdrop, .drawer-backdrop, .menu-backdrop");
    if (open) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); (open as HTMLElement).click(); return; }
    if (canGoBack && location.pathname !== "/") history.back();
    else App.exitApp();
  });
  // Facebook login (Lead Ads connect) comes back as com.leadnestmarketingco.crm://meta-callback?code=…&state=…
  App.addListener("appUrlOpen", async ({ url }) => {
    if (!url.includes("meta-callback")) return;
    const q = new URL(url.replace(/^[a-z.]+:\/\//, "https://app/")).searchParams;
    localStorage.setItem("ln-fb-code", JSON.stringify({ code: q.get("code"), state: q.get("state"), error: q.get("error_description") }));
    import("@capacitor/browser").then(({ Browser }) => Browser.close().catch(() => {}));
    window.dispatchEvent(new Event("ln-fb-code"));
    if (!location.pathname.startsWith("/integrations")) location.href = "/integrations?meta=1";
  });
  SplashScreen.hide().catch(() => {});
}

// ---------- "How did the call go?" after a phone call ----------
const KEY = "ln-pending-call";
export interface PendingCall { leadId: string; at: number }

/** Remember which lead was just called (any tel: link with data-lead). */
export function watchCalls() {
  document.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement | null)?.closest?.("a[href^='tel:']") as HTMLAnchorElement | null;
    const leadId = a?.dataset.lead;
    if (leadId) sessionStorage.setItem(KEY, JSON.stringify({ leadId, at: Date.now() } satisfies PendingCall));
  }, true);
}

/** The call the person just came back from, if any (cleared once read). */
export function takePendingCall(): PendingCall | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as PendingCall | null;
    if (!p) return null;
    const age = Date.now() - p.at;
    if (age < 4000) return null;                 // came straight back: not a call yet
    sessionStorage.removeItem(KEY);
    return age < 3 * 3600e3 ? p : null;
  } catch { return null; }
}

// ---------- Push notifications for new leads ----------
// Only builds that include Firebase (google-services.json) say "/push" in their user agent;
// registering without Firebase would crash older test builds, so we check first.
export const pushCapable = isApp && /LeadnestCRMApp\/push/.test(navigator.userAgent);
const TOKEN_KEY = "ln-push-token";

/** Ask for permission (once) and register this phone for new-lead alerts. Safe to call on every login. */
export async function initPush(save: (token: string) => Promise<unknown>) {
  if (!pushCapable) return;
  const { PushNotifications } = await import("@capacitor/push-notifications");
  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
  if (perm.receive !== "granted") return;
  await PushNotifications.createChannel({
    id: "new_leads", name: "New leads", description: "A new lead arrives or is assigned to you",
    importance: 5, visibility: 0, sound: "default", vibration: true, lights: true, lightColor: "#E5383B",
  }).catch(() => {});
  await PushNotifications.removeAllListeners();
  PushNotifications.addListener("registration", async ({ value }) => {
    localStorage.setItem(TOKEN_KEY, value);
    await save(value);
  });
  PushNotifications.addListener("registrationError", (e) => console.warn("push registration failed", e));
  // Tapping a notification opens that lead
  PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
    const id = (notification.data as any)?.lead_id;
    if (id) location.href = `/?lead=${encodeURIComponent(id)}`;
  });
  await PushNotifications.register();
}

/** This phone's token (to remove it on sign-out). */
export const pushToken = () => localStorage.getItem(TOKEN_KEY);
