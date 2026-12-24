/**
 * Web App Entry Point
 * OWNERSHIP: apps/web/src
 */

import { StrictMode }  from "react";
import { createRoot }  from "react-dom/client";
import App             from "./app/App";
import { initializeAuth } from "./state/authStore";
import { watchSystemTheme } from "./lib/theme";
import { startErrorTracking } from "./lib/errorTracking";
import { registerServiceWorker } from "./lib/push";
import "./styles/globals.css";

// The site was updated while this tab was open: the page it wants to load now has another
// file name. One reload gets the new version (once a minute at most, so it can't loop).
window.addEventListener("vite:preloadError", (e) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem("kojy-reloaded") ?? 0) < 60_000) return;
    sessionStorage.setItem("kojy-reloaded", String(Date.now()));
  } catch { return; }
  e.preventDefault();
  window.location.reload();
});

// Initialize auth session before React renders
// (synchronous store setup — async validation happens inside initialize())
initializeAuth();
// Step 39: light / dark / the device's setting.
watchSystemTheme();
// Sentry, when the server has a DSN for it (loaded on demand; never blocks the page).
void startErrorTracking();
// Step 40: installable app + notifications.
registerServiceWorker();

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found in index.html");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
