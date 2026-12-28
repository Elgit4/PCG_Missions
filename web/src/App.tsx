import { CrestOutlineLoader } from "./components/CrestOutlineLoader";
import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { StaffLogin, type StaffAuthView } from "./components/StaffLogin";
import { PwaInstallButton } from "./components/PwaInstallButton";
import { StaffWelcomeAudio } from "./components/StaffWelcomeAudio";
import { TeamPlacementOnboarding } from "./components/TeamPlacementOnboarding";
import "./team-placement-onboarding.css";

const CHUNK_RECOVERY_PREFIX = "pcg-missions:chunk-recovery:";

async function importWithStaleChunkRecovery<T>(
  load: () => Promise<T>,
  chunkName: string,
): Promise<T> {
  const recoveryKey = CHUNK_RECOVERY_PREFIX + chunkName;
  try {
    const module = await load();
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(recoveryKey);
    }
    return module;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isChunkLoadFailure = /failed to fetch dynamically imported module|importing a module script failed|loading chunk .+ failed/i.test(message);
    if (isChunkLoadFailure && typeof window !== "undefined") {
      try {
        // A tab can outlive a deployment. Its old entry bundle may request a
        // hashed lazy chunk that no longer exists in the newly active release.
        // Reload once to obtain a matching HTML + asset manifest; never loop.
        if (window.sessionStorage.getItem(recoveryKey) !== "1") {
          window.sessionStorage.setItem(recoveryKey, "1");
          window.location.reload();
        }
      } catch {
        // Storage can be unavailable in privacy-restricted browser contexts.
      }
    }
    throw error;
  }
}


class LazyChunkRecoveryBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/failed to fetch dynamically imported module|importing a module script failed|loading chunk .+ failed/i.test(message)) return;
    try {
      // Nested React.lazy imports (for example OverviewDashboard and its icon
      // chunks) can fail after StaffWorkspace itself has loaded. Give each
      // missing hashed URL one recovery reload, without creating a reload loop.
      const key = CHUNK_RECOVERY_PREFIX + "nested:" + message;
      if (window.sessionStorage.getItem(key) !== "1") {
        window.sessionStorage.setItem(key, "1");
        window.location.reload();
      }
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }

  render() {
    return this.state.failed ? <CrestOutlineLoader /> : this.props.children;
  }
}

const StaffWorkspace = lazy(() =>
  importWithStaleChunkRecovery(
    () => import("./components/StaffWorkspace").then((module) => ({ default: module.StaffWorkspace })),
    "staff-workspace",
  ),
);

const PublicVisitorSite = lazy(() =>
  importWithStaleChunkRecovery(
    () => import("./components/PublicVisitorSite").then((module) => ({ default: module.PublicVisitorSite })),
    "public-visitor-site",
  ),
);
import { AuthClientError, PcgAuthClient } from "./lib/auth";
import { CmiApiClient, CmiApiError, type StaffSession } from "./lib/cmi-api";
import { ThemeToggle } from "./lib/theme";
import { formatApplicationError } from "./lib/error-messages";
import { hasSingleWorkspaceBranch } from "./lib/workspace-context";

function StaffApp() {
  const signInInstallAction = <PwaInstallButton compact />;
  const workspaceInstallAction = <PwaInstallButton autoPromptOnFirstUse compact />;
  const configurationError = "";
  const auth = useMemo(() => new PcgAuthClient(), []);
  const api = useMemo(() => new CmiApiClient(), []);

  const [view, setView] = useState<StaffAuthView>("sign-in");
  const [staffSession, setStaffSession] = useState<StaffSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [workspaceRetryAvailable, setWorkspaceRetryAvailable] = useState(false);
  const [welcomeAudioOpen, setWelcomeAudioOpen] = useState(false);
  const [teamPlacementRequired, setTeamPlacementRequired] = useState(false);
  const completeTeamPlacement = useCallback(() => setTeamPlacementRequired(false), []);

  const messageFor = useCallback((cause: unknown): string => cause instanceof AuthClientError ? cause.message : formatApplicationError(cause, "We could not complete the sign-in request. Please try again."), []);

  const clearAuthentication = useCallback(async (clearLocalOnFailure = true): Promise<"server-confirmed" | "device-only" | "unconfirmed"> => {
    let outcome: "server-confirmed" | "device-only" | "unconfirmed" = "server-confirmed";
    try {
      const result = await auth.signOut();
      if (!result.serverRevoked && result.deviceCookieCleared) outcome = "device-only";
    } catch {
      // HttpOnly Better Auth cookies cannot be cleared by JavaScript. Keep the
      // workspace visible unless the Pages gateway confirms a device-only clear.
      outcome = "unconfirmed";
      if (!clearLocalOnFailure) return outcome;
    }
    setStaffSession(null);
    setView("sign-in");
    setNotice("");
    setWorkspaceRetryAvailable(false);
    setTeamPlacementRequired(false);
    return outcome;
  }, [auth]);

  const loadStaffSession = useCallback(async (preloadedSession?: StaffSession) => {
    if (!api) throw new Error("The staff API is not configured.");
    const next = preloadedSession ?? (await api.getStaffSession()).data;
    if (next.must_change_password) {
      setTeamPlacementRequired(false);
      setStaffSession(next);
      setView("change-password");
      setNotice("");
      return next;
    }
    if (!next.branches.length) {
      setStaffSession(null);
      throw new CmiApiError(403, "NO_ACTIVE_BRANCH", "Your account has no active branch assignment. Contact an administrator.", null);
    }
    setStaffSession(next);
    if (next.branches.length === 1) {
      const placement = await api.getTeamPlacementState(next.branches[0].id);
      setTeamPlacementRequired(placement.data.status === "required" || placement.data.status === "rejected");
    } else {
      setTeamPlacementRequired(false);
    }
    try {
      const seenKey = "pcg-missions:staff-welcome:v1:" + next.staff.id;
      const pendingKey = "pcg-missions:staff-welcome-pending:" + next.staff.id;
      if (window.sessionStorage.getItem(pendingKey) === "1" && window.localStorage.getItem(seenKey) !== "1") {
        setWelcomeAudioOpen(true);
      }
    } catch {
      // The password-change handler still opens the guide in the current session.
    }
    setView("sign-in");
    setError("");
    setNotice("");
    return next;
  }, [api]);

  useEffect(() => {
    let current = true;
    let bootstrapExpired = false;
    let timeoutId: number | undefined;
    const initialize = async () => {
      try {
        if (!auth || !api) {
          if (current) setError(configurationError);
          return;
        }
        const recovery = await auth.restoreRecoveryFromUrl();
        if (!current || bootstrapExpired) return;
        if (recovery) {
          setView("recovery");
          setNotice("Your recovery link is ready. Choose a new password to finish resetting your account.");
          return;
        }
        // Start both authenticated session reads together. They are independent
        // same-origin requests, so waiting for one before starting the other
        // adds a full network round trip to every returning staff member's boot.
        const staffSessionResult = api.getStaffSession().then(
          (result) => ({ ok: true as const, session: result.data }),
          (cause: unknown) => ({ ok: false as const, cause }),
        );
        const session = await auth.getSession();
        if (!current || bootstrapExpired || !session) return;
        const staffResult = await staffSessionResult;
        if (!current || bootstrapExpired) return;
        if (!staffResult.ok) throw staffResult.cause;
        await loadStaffSession(staffResult.session);
        if (!current || bootstrapExpired) return;
      } catch (cause) {
        if (!current || bootstrapExpired) return;
        setError(messageFor(cause));
        if (cause instanceof CmiApiError && cause.status === 401) {
          await clearAuthentication();
        } else if (cause instanceof CmiApiError) {
          setWorkspaceRetryAvailable(true);
        }
      } finally {
        if (current) setInitializing(false);
      }
    };
    const initialization = initialize();
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = window.setTimeout(() => {
        bootstrapExpired = true;
        reject(new AuthClientError(
          0,
          "AUTH_BOOTSTRAP_TIMEOUT",
          "The sign-in service is taking too long to respond. You can still use the sign-in form below; please try signing in.",
        ));
      }, 7000);
    });
    void Promise.race([initialization, timeout]).catch((cause) => {
      if (!current) return;
      setError(messageFor(cause));
      setWorkspaceRetryAvailable(false);
      setInitializing(false);
    }).finally(() => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    });
    return () => {
      current = false;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [auth, api, configurationError, loadStaffSession, messageFor, clearAuthentication]);

  const handleSignIn = async (email: string, password: string) => {
    if (!auth) {
      setError(configurationError || "The sign-in service is not configured.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("Checking your staff credentials…");
    setWorkspaceRetryAvailable(false);
    try {
      await auth.signIn(email, password);
      setNotice("Credentials accepted. Connecting to your ministry workspace…");
      await loadStaffSession();
      setWorkspaceRetryAvailable(false);
    } catch (cause) {
      setNotice("");
      if (cause instanceof CmiApiError && cause.status !== 401) {
        // Preserve the valid Auth session. A temporary workspace/API failure
        // must not force the administrator to authenticate again.
        setWorkspaceRetryAvailable(true);
      } else {
        await clearAuthentication();
      }
      setError(messageFor(cause));
    } finally {
      setBusy(false);
      setNotice("");
    }
  };

  const handleRetryWorkspace = async () => {
    if (!auth) return;
    setBusy(true);
    setError("");
    setNotice("Retrying your staff workspace connection…");
    try {
      const session = await auth.getSession();
      if (!session) {
        await clearAuthentication();
        setError("Your sign-in session is no longer available. Please sign in again.");
        return;
      }
      await loadStaffSession();
      setWorkspaceRetryAvailable(false);
    } catch (cause) {
      setNotice("");
      if (cause instanceof CmiApiError && cause.status === 401) {
        await clearAuthentication();
      } else {
        setWorkspaceRetryAvailable(true);
      }
      setError(messageFor(cause));
    } finally {
      setBusy(false);
      setNotice("");
    }
  };

  const handleConnectionTest = async () => {
    if (!auth) {
      setError(configurationError || "The sign-in service is not configured.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await auth.testConnection());
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleResetRequest = async (email: string) => {
    if (!auth) {
      setError(configurationError || "The sign-in service is not configured.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await auth.requestPasswordReset(email);
      setNotice("If this address belongs to an active staff account, the church administrators have been notified. An administrator will verify your request and provide a temporary password through a private channel. You must change it at your next sign-in.");
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleSetPassword = async (password: string) => {
    if (!auth || !api) {
      setError(configurationError || "The sign-in service is not configured.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await auth.completePasswordChange(password);
      const updatedSession = await loadStaffSession();
      const seenKey = "pcg-missions:staff-welcome:v1:" + updatedSession.staff.id;
      const pendingKey = "pcg-missions:staff-welcome-pending:" + updatedSession.staff.id;
      try {
        window.sessionStorage.setItem(pendingKey, "1");
        setWelcomeAudioOpen(window.localStorage.getItem(seenKey) !== "1");
      } catch {
        setWelcomeAudioOpen(true);
      }
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.code === "PASSWORD_SETUP_EXPIRED") {
        // The temporary credential is no longer eligible for first-login
        // setup. End the authenticated session and send the staff member to
        // the existing administrator-approved reset request flow.
        await clearAuthentication();
        setView("forgot-password");
        setError(messageFor(cause));
      } else {
        setError(messageFor(cause));
        // A password update can succeed before the completion transaction is
        // confirmed. Keep this screen open so the user can safely retry.
      }
    } finally {
      setBusy(false);
    }
  };

  const completeWelcomeAudio = () => {
    if (staffSession?.staff.id) {
      const seenKey = "pcg-missions:staff-welcome:v1:" + staffSession.staff.id;
      const pendingKey = "pcg-missions:staff-welcome-pending:" + staffSession.staff.id;
      try {
        window.localStorage.setItem(seenKey, "1");
        window.sessionStorage.removeItem(pendingKey);
      } catch {
        // Keep the completion in this mounted app even when browser storage is unavailable.
      }
    }
    setWelcomeAudioOpen(false);
  };

  const signOut = async () => {
    setBusy(true);
    setError("");
    try {
      const outcome = await clearAuthentication(false);
      if (outcome === "unconfirmed") {
        throw new AuthClientError(
          0,
          "SIGN_OUT_NOT_CONFIRMED",
          "We could not confirm sign-out or clear this browser's session cookie. Your session may still be active. Check your connection and keep this device attended.",
        );
      }
      if (outcome === "device-only") {
        setNotice("This browser has been signed out and its session cookie cleared. The secure service could not revoke the stored session, so any copy on another device may remain valid until it expires. An authorised Admin/Pastor must complete an approved password reset after the service recovers to revoke the remaining sessions.");
      }
    } catch (cause) {
      setError(messageFor(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  if (initializing) {
    return <CrestOutlineLoader />;
  }

  if (
    staffSession &&
    !staffSession.must_change_password &&
    api &&
    !hasSingleWorkspaceBranch(staffSession.branches)
  ) {
    return (
      <main className="staff-login-page">
        <aside className="staff-login-aside" aria-label="PCG Missions workspace security">
          <div className="staff-login-brand">
            <span className="staff-login-brand-mark"><img src="/logo.svg" alt="" /></span>
            <span className="staff-login-brand-copy"><strong>PCG MISSIONS</strong><small>STAFF WORKSPACE</small></span>
          </div>
          <div className="staff-login-aside-content">
            <p className="staff-login-overline">SECURE WORKSPACE ACCESS</p>
            <h1>Clear access. <em>Safer ministry.</em></h1>
            <p className="staff-login-aside-description">
              Your staff workspace is protected by active role and branch assignments.
            </p>
          </div>
        </aside>
        <section className="staff-login-main" aria-labelledby="workspace-context-title">
          <div className="staff-login-mobile-brand">
            <span className="staff-login-brand-mark"><img src="/logo.svg" alt="" /></span>
            <span className="staff-login-brand-copy"><strong>PCG MISSIONS</strong><small>STAFF WORKSPACE</small></span>
          </div>
          <div className="staff-login-form-wrap staff-login-auth-wrap">
            <div className="staff-login-security-label">WORKSPACE ACCESS CHECK</div>
            <h1 id="workspace-context-title">Workspace access needs review</h1>
            {error && <p role="alert">{error}</p>}
            <p role="alert">
              {staffSession.branches.length === 0
                ? "This account has no active workspace assignment. Ask an administrator to assign the correct workspace before signing in again."
                : staffSession.branches.length > 1
                ? "This account has more than one active workspace assignment. Ask an administrator to confirm the correct workspace before signing in again."
                : "This account's workspace assignment could not be verified. Ask an administrator to review the assignment before signing in again."}
            </p>
            <button type="button" className="cmi-button cmi-button-primary" onClick={() => { void signOut().catch(() => undefined); }} disabled={busy}>
              Sign out
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (staffSession && !staffSession.must_change_password && teamPlacementRequired && api && staffSession.branches.length === 1) {
    return (
      <TeamPlacementOnboarding
        api={api}
        branchId={staffSession.branches[0].id}
        staffName={staffSession.staff.full_name}
        onComplete={completeTeamPlacement}
      />
    );
  }

  if (staffSession && !staffSession.must_change_password && api) {
    return (
      <>
        {welcomeAudioOpen ? <StaffWelcomeAudio staffName={staffSession.staff.full_name} onComplete={completeWelcomeAudio} /> : null}
        <LazyChunkRecoveryBoundary>
          <Suspense fallback={<CrestOutlineLoader />}>
            <StaffWorkspace api={api} session={staffSession} onSignOut={async () => await signOut()} installAction={workspaceInstallAction} />
          </Suspense>
        </LazyChunkRecoveryBoundary>
      </>
    );
  }

  return (
    <StaffLogin
      view={view}
      themeToggle={<ThemeToggle />}
      installAction={signInInstallAction}
      configurationError={configurationError}
      error={error}
      notice={notice}
      busy={busy}
      onViewChange={(nextView) => {
        setError("");
        setNotice("");
        setWorkspaceRetryAvailable(false);
        setView(nextView);
      }}
      onSignIn={handleSignIn}
      onRetryWorkspace={workspaceRetryAvailable ? handleRetryWorkspace : undefined}
      onRequestReset={handleResetRequest}
      onSetPassword={handleSetPassword}
      onSignOut={signOut}
      onTestConnection={handleConnectionTest}
    />
  );
}


export default function App() {
  const pathname = typeof window === "undefined"
    ? "/"
    : window.location.pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/visit" || pathname.startsWith("/visit/")) {
    return (
      <Suspense fallback={<CrestOutlineLoader />}>
        <PublicVisitorSite />
      </Suspense>
    );
  }
  return <StaffApp />;
}
