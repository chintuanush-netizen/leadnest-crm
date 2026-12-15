// Android app (Capacitor) helpers. Everything here is a no-op in a normal browser.
import { Capacitor } from "@capacitor/core";

export const isApp = Capacitor.isNativePlatform();

/** Back button, status bar, splash. Called once at startup. */
export async function initNative() {
  if (!isApp) return;
  document.documentElement.classList.add("in-app");
  const [{ App }, { SplashScreen }] = await Promise.all([import("@capacitor/app"), import("@capacitor/splash-screen")]);
  App.addListener("backButton", ({ canGoBack }) => {
    // close an open drawer/modal first, like the Escape key
    const open = document.querySelector(".drawer-backdrop, .modal-backdrop");
    if (open) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); (open as HTMLElement).click(); return; }
    if (canGoBack && location.pathname !== "/") history.back();
    else App.exitApp();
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
