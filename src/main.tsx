import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";
import App from "./App";
import { SessionProvider } from "./context/Session";
import { isDemo } from "./lib/supabase";
import "./styles.css";
import { initNative, watchCalls } from "./lib/native";

watchCalls();
initNative();

// Phones: tables marked "stack-mobile" turn into cards; each cell gets its column name as a label.
function labelCells() {
  document.querySelectorAll<HTMLTableElement>("table.stack-mobile").forEach((t) => {
    const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent?.trim() ?? "");
    t.querySelectorAll("tbody tr").forEach((tr) => {
      [...tr.children].forEach((td, i) => { if (heads[i] && (td as HTMLElement).dataset.label !== heads[i]) (td as HTMLElement).dataset.label = heads[i]; });
    });
  });
}
new MutationObserver(labelCells).observe(document.documentElement, { childList: true, subtree: true });

const Router = isDemo ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isDemo && <div className="demo-banner">Demo mode: sample data, nothing is saved. A new Meta lead arrives about 8 seconds after opening.</div>}
    <Router>
      <SessionProvider>
        <App />
      </SessionProvider>
    </Router>
  </React.StrictMode>,
);
