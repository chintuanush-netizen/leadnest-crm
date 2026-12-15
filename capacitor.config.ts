import type { CapacitorConfig } from "@capacitor/cli";

// The Android app opens the live CRM, so every web update reaches the app instantly
// (no Play Store update needed). The bundled `dist` is only an offline fallback.
const config: CapacitorConfig = {
  appId: "com.leadnestmarketingco.crm",
  appName: "Leadnest CRM",
  webDir: "dist",
  server: {
    url: "https://crm.leadnestmarketingco.com",
    androidScheme: "https",
    errorPath: "offline.html",
  },
  android: {
    allowMixedContent: false,
    // "/push" tells the web app this build includes Firebase, so it may register for notifications
    appendUserAgent: process.env.LN_PUSH ? "LeadnestCRMApp/push" : "LeadnestCRMApp",
  },
  plugins: {
    PushNotifications: { presentationOptions: ["badge", "sound", "alert"] },
    SplashScreen: { launchShowDuration: 800, backgroundColor: "#ffffff", showSpinner: false },
  },
};

export default config;
