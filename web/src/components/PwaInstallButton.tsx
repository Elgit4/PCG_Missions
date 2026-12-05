import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import "./PwaInstallButton.css";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type InstallHelp = "ios" | "android" | "desktop" | "generic";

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

export function PwaInstallButton() {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => typeof window !== "undefined" && isStandalone());
  const [help, setHelp] = useState<InstallHelp | null>(null);

  useEffect(() => {
    const capturePrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const markInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
      setHelp(null);
    };
    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", markInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  const install = async () => {
    if (!installPrompt) {
      setHelp(getInstallHelp());
      return;
    }
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (choice.outcome === "accepted") {
        setInstalled(true);
        setHelp(null);
      } else {
        setHelp(getInstallHelp());
      }
    } catch {
      setInstallPrompt(null);
      setHelp(getInstallHelp());
    }
  };

  if (installed) return null;

  return (
    <div className="pcg-pwa-install">
      <button
        type="button"
        className="pcg-pwa-install-trigger"
        onClick={() => void install()}
        aria-haspopup="dialog"
        aria-expanded={Boolean(help)}
        aria-controls="pcg-pwa-install-help"
      >
        <Download size={17} aria-hidden="true" />
        <span>Install app</span>
      </button>
      {help && (
        <div className="pcg-pwa-install-backdrop" onClick={() => setHelp(null)}>
          <section
            className="pcg-pwa-install-panel"
            id="pcg-pwa-install-help"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pcg-pwa-install-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" className="pcg-pwa-install-close" onClick={() => setHelp(null)} aria-label="Close installation instructions">
              <X size={18} aria-hidden="true" />
            </button>
            <span className="pcg-pwa-install-mark"><Download size={20} aria-hidden="true" /></span>
            <h2 id="pcg-pwa-install-title">Add PCG Missions to your device</h2>
            <p>Install the app for a dedicated home-screen or desktop shortcut. Your staff account and permissions stay protected by the normal sign-in process.</p>
            {help === "ios" ? (
              <ol><li>Open this page in <strong>Safari</strong>.</li><li>Tap the <strong>Share</strong> button.</li><li>Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li></ol>
            ) : help === "android" ? (
              <ol><li>Open this page in <strong>Chrome</strong>.</li><li>Tap the browser menu <strong>⋮</strong>.</li><li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong> and follow the prompt.</li></ol>
            ) : help === "desktop" ? (
              <ol><li>Open this page in <strong>Chrome</strong> or <strong>Microsoft Edge</strong>.</li><li>Select the install icon in the address bar, or open the browser menu.</li><li>Choose <strong>Install PCG Missions</strong> and confirm.</li></ol>
            ) : (
              <ol><li>Open this page in a browser that supports installing web apps.</li><li>Open the browser menu and look for <strong>Install app</strong> or <strong>Add to Home Screen</strong>.</li><li>Follow the on-screen confirmation.</li></ol>
            )}
            <p className="pcg-pwa-install-note">Installation saves an app shortcut on this device; it does not create a separate staff account or store private ministry records for offline use.</p>
          </section>
        </div>
      )}
    </div>
  );
}
