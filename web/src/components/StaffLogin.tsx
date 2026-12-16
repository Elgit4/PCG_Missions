import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { AlertCircle, ArrowLeft, Check, CheckCircle2, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { ElTechWordmark } from "./ElTechWordmark";
import "./StaffLogin.css";

export type StaffAuthView = "sign-in" | "forgot-password" | "recovery" | "change-password";

interface StaffLoginProps {
  view: StaffAuthView;
  themeToggle?: ReactNode;
  installAction?: ReactNode;
  configurationError?: string;
  error?: string;
  notice?: string;
  busy?: boolean;
  onViewChange: (view: StaffAuthView) => void;
  onSignIn: (email: string, password: string) => Promise<void>;
  onRetryWorkspace?: () => Promise<void>;
  onRequestReset: (email: string) => Promise<void>;
  onSetPassword: (password: string) => Promise<void>;
  onSignOut?: () => Promise<void>;
  onTestConnection: () => Promise<void>;
}

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

export function StaffLogin({
  view,
  themeToggle,
  installAction,
  configurationError = "",
  error = "",
  notice = "",
  busy = false,
  onViewChange,
  onSignIn,
  onRetryWorkspace,
  onRequestReset,
  onSetPassword,
  onSignOut,
  onTestConnection,
}: StaffLoginProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState("");
  const [capsLock, setCapsLock] = useState(false);

  useEffect(() => {
    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setLocalError("");
    setCapsLock(false);
  }, [view]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLocalError("");
    if (view === "sign-in") {
      if (!email.trim() || !password) {
        setLocalError("Enter your staff email and password.");
        return;
      }
      if (!isEmail(email)) {
        setLocalError("Enter a valid email address.");
        return;
      }
      await onSignIn(email, password);
      return;
    }
    if (view === "forgot-password") {
      if (!email.trim()) {
        setLocalError("Enter the email address on your staff account.");
        return;
      }
      if (!isEmail(email)) {
        setLocalError("Enter a valid email address.");
        return;
      }
      await onRequestReset(email);
      return;
    }
    if (newPassword.length < 12) {
      setLocalError("Use at least 12 characters for your new password.");
      return;
    }
    if (
      !/[a-z]/.test(newPassword) ||
      !/[A-Z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword) ||
      !/[^A-Za-z0-9]/.test(newPassword)
    ) {
      setLocalError("Use uppercase and lowercase letters, a number and a symbol.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError("The passwords do not match.");
      return;
    }
    await onSetPassword(newPassword);
  };

  const isPasswordSetup = view === "recovery" || view === "change-password";
  const debugMode = typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("debug") === "1";
  const showConnectionDiagnostics = debugMode || Boolean(error || configurationError);
  const passwordChecks = [
    { label: "At least 12 characters", valid: newPassword.length >= 12 },
    { label: "An uppercase letter", valid: /[A-Z]/.test(newPassword) },
    { label: "A lowercase letter", valid: /[a-z]/.test(newPassword) },
    { label: "A number", valid: /[0-9]/.test(newPassword) },
    { label: "A symbol", valid: /[^A-Za-z0-9]/.test(newPassword) },
  ];
  const passwordStrength = passwordChecks.filter((check) => check.valid).length;
  const title = view === "sign-in"
    ? "Welcome back"
    : view === "forgot-password"
    ? "Reset your password"
    : view === "recovery"
    ? "Choose a new password"
    : "Set your private password";
  const description = view === "sign-in"
    ? "Sign in securely to your staff workspace."
    : view === "forgot-password"
    ? "An authorised Admin/Pastor reviews your request before a temporary password is issued."
    : view === "recovery"
    ? "Your reset request has been approved. Choose a password only you know."
    : "Replace your temporary password to unlock the workspace.";

  const alertMessage = configurationError || localError || error;
  const strengthLabel = newPassword.length === 0 ? "Not entered" : passwordStrength < 3 ? "Weak" : passwordStrength < 5 ? "Good" : "Strong";
  const trackCapsLock = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState("CapsLock"));
  const goTo = (nextView: StaffAuthView) => {
    setLocalError("");
    onViewChange(nextView);
  };

  const passwordInput = (
    id: string,
    label: string,
    value: string,
    onChange: (next: string) => void,
    autoComplete: "current-password" | "new-password",
    withToggle: boolean,
  ) => (
    <div className="pcg-auth-field">
      <div className="pcg-auth-label-row">
        <label htmlFor={id}>{label}</label>
      </div>
      <div className="pcg-auth-control">
        <input
          id={id}
          className={withToggle ? "pcg-auth-input pcg-auth-input-with-toggle" : "pcg-auth-input"}
          type={showPassword ? "text" : "password"}
          name={id}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          maxLength={128}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={trackCapsLock}
          onKeyUp={trackCapsLock}
          required
          disabled={busy}
        />
        {withToggle && (
          <button
            type="button"
            className="pcg-auth-toggle"
            onClick={() => setShowPassword((shown) => !shown)}
            aria-label={showPassword ? "Hide password" : "Show password"}
            aria-controls={id}
          >
            {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <main className="pcg-auth pcg-auth-page-simple" data-testid="staff-login-page-simple" aria-label="SECURE STAFF PORTAL">
      <div className="pcg-auth-layout">
        <section className="pcg-auth-main" aria-label="Staff sign in">
          <div className="pcg-auth-toolbar">{installAction}{themeToggle}</div>
          <div className="pcg-auth-center">
            <section className="pcg-auth-card" aria-labelledby="staff-login-title">
              <header className="pcg-auth-header">
                <span className="pcg-auth-crest"><img src="/logo.svg" alt="" width="60" height="68" /></span>
                <p className="pcg-auth-brand" data-testid="staff-login-simple-brand">PCG Missions</p>
                <h1 id="staff-login-title">{title}</h1>
                <p className="pcg-auth-description">{description}</p>
              </header>

              {alertMessage && (
                <div className="pcg-auth-message pcg-auth-error" role="alert">
                  <AlertCircle size={18} aria-hidden="true" />
                  <span>{alertMessage}</span>
                </div>
              )}
              {notice && (
                <div className="pcg-auth-message pcg-auth-notice" role="status">
                  <CheckCircle2 size={18} aria-hidden="true" />
                  <span>{notice}</span>
                </div>
              )}

              <form className="pcg-auth-form staff-login-auth-form" noValidate aria-busy={busy} onSubmit={(event) => void submit(event)}>
                {view !== "change-password" && view !== "recovery" && (
                  <div className="pcg-auth-field">
                    <div className="pcg-auth-label-row"><label htmlFor="email">Email address</label></div>
                    <input
                      id="email"
                      className="pcg-auth-input"
                      type="email"
                      name="email"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      inputMode="email"
                      enterKeyHint={view === "sign-in" ? "next" : "send"}
                      maxLength={254}
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      required
                      disabled={busy}
                    />
                  </div>
                )}

                {view === "sign-in" && passwordInput(
                  "password", "Password", password, setPassword, "current-password", true,
                )}
                {view === "sign-in" && (
                  <div className="pcg-auth-forgot-row">
                    <button type="button" className="pcg-auth-link" onClick={() => goTo("forgot-password")}>
                      Forgot password?
                    </button>
                  </div>
                )}

                {isPasswordSetup && (
                  <>
                    {passwordInput("new-password", "New password", newPassword, setNewPassword, "new-password", true)}
                    {passwordInput("confirm-password", "Confirm new password", confirmPassword, setConfirmPassword, "new-password", false)}
                    <div className="pcg-auth-strength">
                      <div className="pcg-auth-strength-heading">
                        <span>Password strength</span><strong aria-live="polite">{strengthLabel}</strong>
                      </div>
                      <div className="pcg-auth-strength-track" role="progressbar" aria-label="Password strength" aria-valuemin={0} aria-valuemax={5} aria-valuenow={passwordStrength}>
                        <span style={{ width: String(passwordStrength * 20) + "%" }} />
                      </div>
                      <ul>
                        {passwordChecks.map((check) => (
                          <li key={check.label} className={check.valid ? "valid" : ""}>
                            {check.valid ? <Check size={14} aria-hidden="true" /> : <i aria-hidden="true" />}
                            {check.label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </>
                )}

                {capsLock && view !== "forgot-password" && <p className="pcg-auth-caps" role="status">Caps Lock is on.</p>}

                <button type="submit" className="pcg-auth-submit staff-login-submit" disabled={busy}>
                  {busy && <LoaderCircle className="pcg-auth-spinner" size={18} aria-hidden="true" />}
                  {busy ? "Please wait…" : view === "sign-in" ? "Sign in" : view === "forgot-password" ? "Send reset request" : "Save new password"}
                </button>
              </form>

              {view === "change-password" && onSignOut && (
                <div className="pcg-auth-actions">
                  <button type="button" className="pcg-auth-link" disabled={busy} onClick={() => void onSignOut()}>
                    <ArrowLeft size={16} aria-hidden="true" /> Back to staff sign in
                  </button>
                </div>
              )}

              {view !== "sign-in" && view !== "change-password" && (
                <div className="pcg-auth-actions">
                  <button type="button" className="pcg-auth-link" onClick={() => goTo("sign-in")}><ArrowLeft size={16} aria-hidden="true" /> Back to sign in</button>
                </div>
              )}

              {view === "sign-in" && showConnectionDiagnostics && (
                <div className="pcg-auth-actions">
                  <button type="button" className="pcg-auth-link" disabled={busy} onClick={() => void onTestConnection()}>Run connection diagnostics</button>
                  {onRetryWorkspace && <button type="button" className="pcg-auth-link" disabled={busy} onClick={() => void onRetryWorkspace()}>Retry workspace connection</button>}
                </div>
              )}

              <p className="pcg-auth-help">
                {view === "sign-in"
                  ? "No staff account? Contact an authorised church administrator."
                  : view === "change-password"
                  ? "Your administrator cannot see your new password."
                  : "Need help? Contact an authorised church administrator."}
              </p>
            </section>
          </div>
          <footer className="pcg-auth-footer">
            <a href="/visit">Visit public site</a>
            <span className="pcg-auth-footer-attribution">
              <span>PCG Missions · Powered by</span>
              <ElTechWordmark className="pcg-auth-footer-wordmark" />
            </span>
          </footer>
        </section>

        <aside className="pcg-auth-visual" aria-label="PCG Missions global ministry network">
          <div className="pcg-auth-visual-glow" aria-hidden="true" />
          <svg className="pcg-auth-globe" viewBox="0 0 760 760" role="img" aria-label="Abstract globe with connected ministry network">
            <defs>
              <radialGradient id="pcg-globe-fill" cx="38%" cy="30%" r="72%">
                <stop offset="0%" stopColor="#24466a" stopOpacity=".72" />
                <stop offset="72%" stopColor="#0b1c32" stopOpacity=".34" />
                <stop offset="100%" stopColor="#07111f" stopOpacity=".12" />
              </radialGradient>
              <linearGradient id="pcg-globe-line" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#e6c98c" stopOpacity=".12" />
                <stop offset="48%" stopColor="#e6c98c" stopOpacity=".78" />
                <stop offset="100%" stopColor="#78b5e8" stopOpacity=".18" />
              </linearGradient>
              <clipPath id="pcg-globe-clip"><circle cx="380" cy="380" r="285" /></clipPath>
            </defs>
            <circle cx="380" cy="380" r="300" fill="none" stroke="#d7b979" strokeOpacity=".12" strokeWidth="1" />
            <circle cx="380" cy="380" r="285" fill="url(#pcg-globe-fill)" stroke="#d7b979" strokeOpacity=".55" strokeWidth="1.5" />
            <g clipPath="url(#pcg-globe-clip)" fill="none" stroke="url(#pcg-globe-line)" strokeWidth="1.15">
              <ellipse cx="380" cy="380" rx="118" ry="285" />
              <ellipse cx="380" cy="380" rx="220" ry="285" />
              <ellipse cx="380" cy="380" rx="285" ry="112" />
              <ellipse cx="380" cy="380" rx="285" ry="205" />
              <path d="M95 380H665M118 278H642M118 482H642M380 95V665" />
              <path d="M178 192L285 268L380 212L485 300L592 235M130 410L245 350L335 430L450 390L610 475M205 570L300 500L410 555L520 500L635 570" />
              <path d="M245 155L285 268L245 350L300 500L205 570M485 150L485 300L450 390L520 500L520 620M592 235L610 475L635 570" />
            </g>
            <g fill="#e7cb91" stroke="#08182b" strokeWidth="5">
              <circle cx="285" cy="268" r="8" /><circle cx="380" cy="212" r="7" /><circle cx="485" cy="300" r="9" />
              <circle cx="245" cy="350" r="7" /><circle cx="335" cy="430" r="9" /><circle cx="450" cy="390" r="7" />
              <circle cx="300" cy="500" r="8" /><circle cx="410" cy="555" r="7" /><circle cx="520" cy="500" r="9" />
              <circle cx="178" cy="192" r="6" /><circle cx="592" cy="235" r="6" /><circle cx="635" cy="570" r="6" />
            </g>
            <circle cx="380" cy="380" r="322" fill="none" stroke="#d7b979" strokeOpacity=".22" strokeDasharray="2 12" />
          </svg>
          <div className="pcg-auth-visual-copy">
            <span className="pcg-auth-visual-kicker">ONE MISSION · MANY HANDS</span>
            <h2>Reaching people.<br /><em>Strengthening</em> communities.</h2>
            <p>One trusted workspace for follow-up, pastoral care and ministry coordination.</p>
          </div>
          <div className="pcg-auth-visual-footer"><span>PCG MISSIONS</span><span>THAT THEY ALL MAY BE ONE</span></div>
        </aside>
      </div>
    </main>
  );
}
