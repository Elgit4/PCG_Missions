import "@fontsource-variable/inter";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import "../production.css";
import "./ui-refresh.css";
import "./production-polish.css";
import "./frontend-system.css";
import "./workspace-layout-polish.css";
import "./sidebar-redesign.css";
import "./mobile-workspace-stability.css";
import "./login-simplification.css";
import "./mobile-navigation-restoration.css";
import "./mobile-usability-final.css";
import "./dark-mode-black.css";
import "./mobile-overview-metrics.css";
import "./dark-mode-contrast-mobile-final.css";
import "./staff-workspace-refinement.css";
import "./overview-hero-kente.css";
import "./eltech-brand.css";
import "./global-success-feedback.css";
import "./staff-welcome-audio.css";
import "./mobile-topbar-polish.css";
import "./mobile-first-final.css";
import App from "./App";
import { ThemeProvider } from "./lib/theme";
import "./professional-design-system.css";
import "./remaining-workspaces-polish.css";
import "./teams-staff-events-polish.css";
import "./overview-dashboard-redesign.css";
import "./overview-reference-refinement.css";
import "./mobile-notification-dropdown.css";
import "./typography-readability.css";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("The root application element was not found.");

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode><ThemeProvider><App /></ThemeProvider></React.StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => {
    // The staff workspace remains fully online-first if installation is unavailable.
  });
}

/* Mobile workspace refinements are the final cascade layer. */
import "./mobile-more-menu-polish.css";
import "./team-actions-menu.css";
import "./people-workspace-refinement.css";
