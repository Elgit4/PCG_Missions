import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bell, BellRing, CheckCheck, Circle, LoaderCircle, X } from "lucide-react";
import { CmiApiError, type CmiApiClient, type StaffNotificationRecord } from "../lib/cmi-api";

type Target = StaffNotificationRecord["target_type"];
type PushState = "checking" | "off" | "enabled" | "denied" | "unsupported" | "working";
interface Props {
  api: CmiApiClient;
  branchId: string;
  onNavigate: (target: Target) => void;
  onOpenContacts: (contactId?: string) => void;
  onOpenChat: () => void;
  onSessionExpired: () => void;
}
function relativeTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Recently";
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}
function decodeApplicationServerKey(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function getAppServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  if (import.meta.env.PROD) return navigator.serviceWorker.ready;
  return undefined;
}
export function StaffNotificationCenter({ api, branchId, onNavigate, onOpenContacts, onOpenChat, onSessionExpired }: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<StaffNotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [liveAlert, setLiveAlert] = useState<StaffNotificationRecord | null>(null);
  const [pushState, setPushState] = useState<PushState>("checking");
  const [pushError, setPushError] = useState("");
  const seenNotificationIds = useRef<Set<string>>(new Set());
  const notificationsPrimed = useRef(false);
  const requestVersion = useRef(0);
  const activeBranchId = useRef(branchId);

  const load = useCallback(async (quiet = false) => {
    if (!branchId) return;
    const version = ++requestVersion.current;
    if (!quiet) setLoading(true);
    try {
      const result = await api.listStaffNotifications(branchId, 30);
      if (version !== requestVersion.current) return;
      const notifications = result.data.notifications;
      if (!notificationsPrimed.current) {
        // Seed existing inbox entries so old unread items do not appear as fresh pop-ups.
        for (const item of notifications) seenNotificationIds.current.add(item.id);
      } else if (document.visibilityState === "visible") {
        // Show one newly arrived item per poll. Additional arrivals remain queued
        // as unseen IDs and are surfaced on subsequent refreshes.
        const freshAlert = notifications.find((item) => !seenNotificationIds.current.has(item.id));
        if (freshAlert) {
          setLiveAlert(freshAlert);
          seenNotificationIds.current.add(freshAlert.id);
        }
      }
      if (seenNotificationIds.current.size > 100) {
        seenNotificationIds.current = new Set([
          ...notifications.map((item) => item.id).filter((id) => seenNotificationIds.current.has(id)),
        ]);
      }
      notificationsPrimed.current = true;
      setItems(notifications);
      setUnread(result.data.unread_count);
      setError("");
    } catch (cause) {
      if (version !== requestVersion.current) return;
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
        return;
      }
      // Preserve the last known-good inbox snapshot and unread badge during
      // transient polling failures. A quiet 15-second refresh must not make
      // pending ministry work disappear from the staff workspace.
      if (!quiet) setError("Notifications are temporarily unavailable. Try refreshing.");
    } finally {
      if (version === requestVersion.current && !quiet) setLoading(false);
    }
  }, [api, branchId, onSessionExpired]);

  useLayoutEffect(() => {
    activeBranchId.current = branchId;
    requestVersion.current += 1;
    setItems([]);
    setUnread(0);
    setLiveAlert(null);
    seenNotificationIds.current.clear();
    notificationsPrimed.current = false;
    setError("");
    setLoading(false);
    setPushError("");
    setPushState("checking");
    setSavingId(null);
  }, [branchId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!branchId) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }
    let active = true;
    const permission = Notification.permission;
    if (permission === "denied") {
      setPushState("denied");
      return () => { active = false; };
    }
    getAppServiceWorkerRegistration().then(async (registration) => {
      if (!registration) {
        if (active) setPushState("unsupported");
        return;
      }
      const subscription = await registration.pushManager.getSubscription();
      if (!active) return;
      if (!subscription || permission !== "granted") {
        setPushState("off");
        setPushError("");
        return;
      }
      // A browser-side subscription can survive a failed account save or a
      // switch of staff profile. Confirm it belongs to this staff account
      // before presenting Web Push as enabled.
      try {
        const status = await api.checkStaffPushSubscription(branchId, subscription.endpoint);
        if (!active) return;
        if (status.data.subscribed) {
          setPushState("enabled");
          setPushError("");
        } else {
          setPushState("off");
          setPushError("This browser has a saved alert subscription that is not linked to your PCG Missions account. Enable alerts to reconnect this device.");
        }
      } catch (cause) {
        if (!active) return;
        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
        else setPushError("We couldn't verify this device's saved alert subscription. Reconnect alerts to check it again.");
        setPushState("off");
      }
    }).catch((cause) => {
      if (!active) return;
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else {
        setPushState("unsupported");
        setPushError("We couldn't check notification support on this device.");
      }
    });
    return () => { active = false; };
  }, [branchId, api, onSessionExpired]);

  useEffect(() => {
    if (!liveAlert) return;
    const timer = window.setTimeout(() => setLiveAlert(null), 9000);
    return () => window.clearTimeout(timer);
  }, [liveAlert]);

  const enablePush = async () => {
    if (!branchId || pushState === "working") return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }
    setPushState("working");
    setPushError("");
    try {
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushState(permission === "denied" ? "denied" : "off");
        setPushError(permission === "denied"
          ? "Notifications are blocked for this site. Allow them in your browser's site settings."
          : "Allow notifications to enable alerts on this device.");
        return;
      }
      const registration = await getAppServiceWorkerRegistration();
      if (!registration) throw new Error("Open the installed PCG Missions app in a supported browser before enabling alerts.");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        const publicKey = await api.getStaffPushPublicKey(branchId);
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeApplicationServerKey(publicKey.data.public_key) as BufferSource,
        });
      }
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
        throw new Error("The browser returned an incomplete push subscription.");
      }
      await api.saveStaffPushSubscription(branchId, {
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      });
      setPushState("enabled");
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else setPushError(cause instanceof Error ? cause.message : "Could not enable alerts on this device.");
      setPushState("off");
    }
  };

  const disablePush = async () => {
    if (!branchId || pushState === "working") return;
    setPushState("working");
    setPushError("");
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration ? await registration.pushManager.getSubscription() : null;
      if (subscription) {
        await api.removeStaffPushSubscription(branchId, subscription.endpoint);
        await subscription.unsubscribe();
      }
      setPushState("off");
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else setPushError("Could not turn off alerts on this device. Please try again.");
      setPushState("enabled");
    }
  };

  const markAll = async () => {
    if (!unread || savingId) return;
    setSavingId("all");
    try {
      const actionBranchId = branchId;
      await api.markAllStaffNotificationsRead(actionBranchId);
      if (activeBranchId.current !== actionBranchId) return;
      setItems((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
      setUnread(0);
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else if (activeBranchId.current === branchId) setError("We couldn't update your notifications. Please try again.");
    } finally {
      if (activeBranchId.current === branchId) setSavingId(null);
    }
  };

  const activate = async (item: StaffNotificationRecord) => {
    if (!item.read_at) {
      setSavingId(item.id);
      try {
        const actionBranchId = branchId;
        await api.markStaffNotificationRead(actionBranchId, item.id);
        if (activeBranchId.current !== actionBranchId) return;
        setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, read_at: new Date().toISOString() } : entry));
        setUnread((count) => Math.max(0, count - 1));
      } catch (cause) {
        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
        else if (activeBranchId.current === branchId) setError("We couldn't update this notification. Please try again.");
        if (activeBranchId.current === branchId) setSavingId(null);
        return;
      }
      if (activeBranchId.current === branchId) setSavingId(null);
    }
    setOpen(false);
    if (item.title === "New chat message") {
      onOpenChat();
    } else if (item.category === "contact_report_submitted" && item.target_type === "contact" && item.target_id) {
      onOpenContacts(item.target_id);
    } else if (item.target_type === "contact_followup_report") onOpenContacts();
    else if (item.target_type) onNavigate(item.target_type);
    else if (item.title === "New contact added" || item.title === "New follow-up report") onOpenContacts();
  };

  return (
    <div className="cmi-notification-center">
      <button type="button" className="cmi-icon-action cmi-notification-trigger"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open} aria-controls="cmi-notification-panel"
        onClick={() => { setOpen((value) => !value); if (!open) void load(); }}>
        <Bell size={18} />
        {unread > 0 && <span className="cmi-notification-count">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {liveAlert && (
        <div className="cmi-live-notification" role="status" aria-live="polite">
          <button type="button" className="cmi-live-notification-open" onClick={() => {
            setLiveAlert(null);
            void activate(liveAlert);
          }}>
            <span className="cmi-live-notification-icon"><BellRing size={18} /></span>
            <span className="cmi-live-notification-copy">
              <strong>{liveAlert.title}</strong>
              <span>{liveAlert.body}</span>
              <small>{relativeTime(liveAlert.created_at)}</small>
            </span>
          </button>
          <button type="button" className="cmi-live-notification-close" aria-label="Dismiss notification"
            onClick={() => setLiveAlert(null)}><X size={16} /></button>
        </div>
      )}
      {open && (
        <>
          <button className="cmi-notification-dismiss" type="button" aria-label="Dismiss notification panel" onClick={() => setOpen(false)} />
          <section className="cmi-notification-panel" id="cmi-notification-panel" aria-label="Notifications">
            <header className="cmi-notification-heading">
              <div><strong>Notifications</strong><small>{unread ? `${unread} unread` : "You're all caught up"}</small></div>
              <span className="cmi-notification-heading-actions">
                <button type="button" onClick={() => void markAll()} disabled={!unread || !!savingId} aria-label="Mark all as read">
                  {savingId === "all" ? <LoaderCircle size={16} className="is-spinning" /> : <CheckCheck size={17} />}
                </button>
                <button type="button" className="cmi-notification-close" onClick={() => setOpen(false)} aria-label="Close notifications">
                  <X size={17} />
                </button>
              </span>
            </header>
            <div className="cmi-push-preferences">
              <div>
                <strong>Desktop and mobile alerts</strong>
                <small>
                  {pushState === "enabled" ? "Alerts are enabled on this device."
                    : pushState === "denied" ? "Notifications are blocked in browser settings."
                      : pushState === "unsupported" ? "This browser cannot receive web push alerts."
                        : "Enable alerts on each phone or computer you use. iPhone and iPad require PCG Missions on the Home Screen."}
                </small>
                {pushError && <small className="cmi-push-error" role="alert">{pushError}</small>}
              </div>
              {pushState === "enabled" ? (
                <button type="button" onClick={() => void disablePush()}>Turn off</button>
              ) : pushState === "off" ? (
                <button type="button" onClick={() => void enablePush()}>Enable</button>
              ) : pushState === "working" || pushState === "checking" ? (
                <button type="button" disabled><LoaderCircle size={15} className="is-spinning" /> {pushState === "checking" ? "Checking" : "Saving"}</button>
              ) : null}
            </div>
            {error && <p className="cmi-notification-error" role="alert">{error}</p>}
            {loading ? <div className="cmi-notification-empty" role="status">Loading notifications…</div> :
              items.length === 0 ? <div className="cmi-notification-empty">No notifications yet. Updates about your assigned work will appear here.</div> :
              <div className="cmi-notification-list">
                {items.map((item) => (
                  <button type="button" className={`cmi-notification-item ${item.read_at ? "" : "unread"}`}
                    key={item.id} onClick={() => void activate(item)} disabled={!!savingId}>
                    <span className="cmi-notification-indicator">{savingId === item.id ? <LoaderCircle size={15} className="is-spinning" /> : !item.read_at ? <Circle size={9} fill="currentColor" /> : <span />}</span>
                    <span className="cmi-notification-copy"><strong>{item.title}</strong><span>{item.body}</span><small>{relativeTime(item.created_at)}</small></span>
                  </button>
                ))}
              </div>
            }
          </section>
        </>
      )}
    </div>
  );
}
