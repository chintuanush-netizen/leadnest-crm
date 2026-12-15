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
    appendUserAgent: "LeadnestCRMApp",
  },
  plugins: {
    SplashScreen: { launchShowDuration: 800, backgroundColor: "#ffffff", showSpinner: false },
  },
};

export default config;
