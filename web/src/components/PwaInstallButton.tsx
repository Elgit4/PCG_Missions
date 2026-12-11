import { useEffect, useState } from "react";
import { Check, Download, ShieldCheck, Smartphone, X, Zap } from "lucide-react";
import "./PwaInstallButton.css";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type InstallHelp = "ios" | "android" | "desktop" | "generic";
type InstallDialog = "welcome" | "help" | null;

interface PwaInstallButtonProps {
  /** Show the one-time introduction when a staff member first enters the workspace. */
  autoPromptOnFirstUse?: boolean;
  /** Render a 44px icon control for the authenticated workspace top bar. */
  compact?: boolean;
}

const INSTALL_ONBOARDING_SEEN_KEY = "pcg-missions:pwa-install-onboarding-seen:v1";
const INSTALLED_KEY = "pcg-missions:pwa-installed:v1";

// Keep the browser's one-use install event across the sign-in -> workspace
// component transition. The browser will not necessarily fire it a second time.
let pendingInstallPrompt: BeforeInstallPromptEvent | null = null;

function readFlag(key: string): boolean {
  try {
    if (window.localStorage.getItem(key) === "1") return true;
  } catch {
    // Some private browsing modes block persistent storage.
  }
  try {
    return window.sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Fall back to a per-tab record when durable storage is unavailable.
  }
  try {
    window.sessionStorage.setItem(key, "1");
  } catch {
    // The UI still works when storage is fully blocked.
  }
}

function getInstallHelp(): InstallHelp {
  const agent = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(agent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  if (/android/i.test(agent)) return "android";
  if (/windows|macintosh|linux/i.test(agent)) return "desktop";
  return "generic";
}

function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches === true
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function hasInstalledMarker(): boolean {
  return readFlag(INSTALLED_KEY);
}

export function PwaInstallButton({
  autoPromptOnFirstUse = false,
  compact = false,
}: PwaInstallButtonProps) {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(() => pendingInstallPrompt);
  const [installed, setInstalled] = useState(() => typeof window !== "undefined" && (isStandalone() || hasInstalledMarker()));
  const [dialog, setDialog] = useState<InstallDialog>(null);

  useEffect(() => {
    const markInstalled = () => {
      writeFlag(INSTALLED_KEY);
      pendingInstallPrompt = null;
      setInstalled(true);
      setInstallPrompt(null);
      setDialog(null);
    };

    const capturePrompt = (event: Event) => {
      event.preventDefault();
      pendingInstallPrompt = event as BeforeInstallPromptEvent;
      setInstallPrompt(pendingInstallPrompt);
    };

    const standaloneQuery = window.matchMedia?.("(display-mode: standalone)");
    const handleDisplayModeChange = (event: MediaQueryListEvent) => {
      if (event.matches) markInstalled();
    };

    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", markInstalled);
    standaloneQuery?.addEventListener?.("change", handleDisplayModeChange);

    if (isStandalone()) {
      markInstalled();
    } else if (autoPromptOnFirstUse && !hasInstalledMarker() && !readFlag(INSTALL_ONBOARDING_SEEN_KEY)) {
      // Mark the first-use introduction before opening it so refreshes and
      // StrictMode effect replays never cause the prompt to loop.
      writeFlag(INSTALL_ONBOARDING_SEEN_KEY);
      setDialog("welcome");
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", markInstalled);
      standaloneQuery?.removeEventListener?.("change", handleDisplayModeChange);
    };
  }, [autoPromptOnFirstUse]);

  useEffect(() => {
    if (!dialog) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialog(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [dialog]);

  const dismissWelcome = () => setDialog(null);

  const install = async () => {
    const prompt = installPrompt ?? pendingInstallPrompt;
    if (!prompt) {
      setDialog("help");
      return;
    }
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      pendingInstallPrompt = null;
      setInstallPrompt(null);
      if (choice.outcome === "accepted") {
        writeFlag(INSTALLED_KEY);
        setInstalled(true);
      }
      // A dismissed native browser prompt is a user decision. Close the
      // introduction and leave the small toolbar icon available for later.
      setDialog(null);
    } catch {
      pendingInstallPrompt = null;
      setInstallPrompt(null);
      setDialog("help");
    }
  };

  const confirmManualInstall = () => {
    writeFlag(INSTALLED_KEY);
    setInstalled(true);
    setDialog(null);
  };

  if (installed) return null;

  return (
    <div className={`pcg-pwa-install${compact ? " is-compact" : ""}`}>
      <button
        type="button"
        className={`pcg-pwa-install-trigger${compact ? " pcg-pwa-install-trigger-compact" : ""}`}
        onClick={() => void install()}
        aria-label="Install PCG Missions"
        title="Install PCG Missions"
        aria-haspopup="dialog"
        aria-expanded={Boolean(dialog)}
        aria-controls="pcg-pwa-install-dialog"
      >
        <Download size={compact ? 19 : 17} aria-hidden="true" />
        {!compact && <span>Install app</span>}
      </button>

      {dialog && (
        <div className="pcg-pwa-install-backdrop" onClick={dismissWelcome}>
          <section
            className={`pcg-pwa-install-panel ${dialog === "welcome" ? "pcg-pwa-install-panel-welcome" : "pcg-pwa-install-panel-help"}`}
            id="pcg-pwa-install-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pcg-pwa-install-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" className="pcg-pwa-install-close" onClick={dismissWelcome} aria-label="Close installation prompt">
              <X size={18} aria-hidden="true" />
            </button>

            {dialog === "welcome" ? (
              <>
                <span className="pcg-pwa-install-mark"><Download size={22} aria-hidden="true" /></span>
                <p className="pcg-pwa-install-eyebrow">YOUR MINISTRY WORKSPACE</p>
                <h2 id="pcg-pwa-install-title">Take PCG Missions with you.</h2>
                <p className="pcg-pwa-install-intro">Add the app to your phone or computer for a cleaner, one-tap way to return to your staff workspace.</p>
                <div className="pcg-pwa-install-benefits">
                  <div><span><Smartphone size={17} aria-hidden="true" /></span><p><strong>Ready on your home screen</strong><small>Open PCG Missions like an app.</small></p></div>
                  <div><span><Zap size={17} aria-hidden="true" /></span><p><strong>Less browser clutter</strong><small>A focused, full-screen workspace.</small></p></div>
                  <div><span><ShieldCheck size={17} aria-hidden="true" /></span><p><strong>Your account stays protected</strong><small>Your normal secure staff sign-in still applies.</small></p></div>
                </div>
                <button type="button" className="pcg-pwa-install-primary" onClick={() => void install()}>
                  <Download size={17} aria-hidden="true" /> Install PCG Missions
                </button>
                <button type="button" className="pcg-pwa-install-secondary" onClick={dismissWelcome}>Not now</button>
                <p className="pcg-pwa-install-note">Installation adds an app shortcut; it does not create a separate staff account or store private ministry records for offline use.</p>
              </>
            ) : (
              <>
                <span className="pcg-pwa-install-mark"><Download size={22} aria-hidden="true" /></span>
                <p className="pcg-pwa-install-eyebrow">INSTALLATION GUIDE</p>
                <h2 id="pcg-pwa-install-title">Add PCG Missions to your device</h2>
                <p className="pcg-pwa-install-intro">Follow the steps for your device. Your account and permissions remain protected by the normal sign-in process.</p>
                {getInstallHelp() === "ios" ? (
                  <ol><li>Open this page in <strong>Safari</strong>.</li><li>Tap the <strong>Share</strong> button.</li><li>Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li></ol>
                ) : getInstallHelp() === "android" ? (
                  <ol><li>Open this page in <strong>Chrome</strong>.</li><li>Tap the browser menu <strong>⋮</strong>.</li><li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>, then follow the prompt.</li></ol>
                ) : getInstallHelp() === "desktop" ? (
                  <ol><li>Open this page in <strong>Chrome</strong> or <strong>Microsoft Edge</strong>.</li><li>Select the install icon in the address bar, or open the browser menu.</li><li>Choose <strong>Install PCG Missions</strong> and confirm.</li></ol>
                ) : (
                  <ol><li>Open this page in a browser that supports installing web apps.</li><li>Open the browser menu and look for <strong>Install app</strong> or <strong>Add to Home Screen</strong>.</li><li>Follow the on-screen confirmation.</li></ol>
                )}
                <div className="pcg-pwa-install-help-actions">
                  <button type="button" className="pcg-pwa-install-secondary" onClick={dismissWelcome}>Not now</button>
                  <button type="button" className="pcg-pwa-install-primary" onClick={confirmManualInstall}>
                    <Check size={17} aria-hidden="true" /> I’ve installed it
                  </button>
                </div>
                <p className="pcg-pwa-install-note">When you open PCG Missions from its installed icon, this download control will stay hidden.</p>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
