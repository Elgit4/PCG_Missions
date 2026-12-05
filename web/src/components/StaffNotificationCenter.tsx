import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bell, BellRing, CheckCheck, Circle, LoaderCircle, X } from "lucide-react";
import { CmiApiError, type CmiApiClient, type StaffNotificationRecord } from "../lib/cmi-api";

type Target = StaffNotificationRecord["target_type"];
interface Props {
  api: CmiApiClient;
  branchId: string;
  onNavigate: (target: Target) => void;
  onOpenContacts: () => void;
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
export function StaffNotificationCenter({ api, branchId, onNavigate, onOpenContacts, onSessionExpired }: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<StaffNotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [liveAlert, setLiveAlert] = useState<StaffNotificationRecord | null>(null);
  const [devicePermission, setDevicePermission] = useState<NotificationPermission | "unsupported">(
    () => typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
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
      if (notificationsPrimed.current && document.visibilityState === "visible") {
        const freshContactAlerts = notifications.filter((item) =>
          item.title === "New contact added" && !seenNotificationIds.current.has(item.id)
        );
        if (freshContactAlerts.length) {
          const newestAlert = freshContactAlerts[0];
          setLiveAlert(newestAlert);
          // Native notifications are optional and only sent after this browser
          // has granted permission. The in-app popup remains available without it.
          if ("Notification" in window && Notification.permission === "granted") {
            try {
              const notificationOptions = {
                body: freshContactAlerts.length === 1
                  ? newestAlert.body
                  : `${freshContactAlerts.length} new contacts were added in your branch.`,
                icon: "/pwa-icon-192.svg",
                tag: "pcg-contact-created",
              };
              // Prefer the registered service worker's notification API for
              // installed mobile PWAs; fall back to the page Notification API
              // for desktop browsers or browsers without showNotification.
              const registration = "serviceWorker" in navigator
                ? await navigator.serviceWorker.getRegistration()
                : undefined;
              if (registration && "showNotification" in registration) {
                await registration.showNotification("PCG Missions · New contact added", notificationOptions);
              } else {
                const popup = new Notification("PCG Missions · New contact added", notificationOptions);
                popup.onclick = () => {
                  window.focus();
                  onOpenContacts();
                  popup.close();
                };
              }
            } catch {
              // Browser or platform restrictions must not suppress the in-app alert.
            }
          }
        }
      }
      for (const item of notifications) seenNotificationIds.current.add(item.id);
      if (seenNotificationIds.current.size > 100) {
        seenNotificationIds.current = new Set(notifications.map((item) => item.id));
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
      setItems([]);
      setUnread(0);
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
    setSavingId(null);
  }, [branchId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 15000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [load]);

  useEffect(() => {
    if (!liveAlert) return;
    const timer = window.setTimeout(() => setLiveAlert(null), 9000);
    return () => window.clearTimeout(timer);
  }, [liveAlert]);

  const enableDeviceAlerts = async () => {
    if (!("Notification" in window)) {
      setDevicePermission("unsupported");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setDevicePermission(permission);
    } catch {
      setDevicePermission(Notification.permission);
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
    if (item.target_type) onNavigate(item.target_type);
    else if (item.title === "New contact added") onOpenContacts();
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
            setOpen(false);
            onOpenContacts();
          }}>
            <span className="cmi-live-notification-icon"><BellRing size={18} /></span>
            <span className="cmi-live-notification-copy">
              <strong>New contact added</strong>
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
          <button className="cmi-notification-dismiss" type="button" aria-label="Close notifications" onClick={() => setOpen(false)} />
          <section className="cmi-notification-panel" id="cmi-notification-panel" aria-label="Notifications">
            <header className="cmi-notification-heading">
              <div><strong>Notifications</strong><small>{unread ? `${unread} unread` : "You're all caught up"}</small></div>
              <button type="button" onClick={() => void markAll()} disabled={!unread || !!savingId} aria-label="Mark all as read">
                {savingId === "all" ? <LoaderCircle size={16} className="is-spinning" /> : <CheckCheck size={17} />}
              </button>
            </header>
            {devicePermission === "default" && (
              <button type="button" className="cmi-notification-device-enable" onClick={() => void enableDeviceAlerts()}>
                Enable pop-up alerts on this device
              </button>
            )}
            {devicePermission === "granted" && <p className="cmi-notification-device-status">Device pop-up alerts are enabled in this browser.</p>}
            {devicePermission === "denied" && <p className="cmi-notification-device-status">Browser alerts are blocked. Allow notifications for this site in your browser settings.</p>}
            {devicePermission === "unsupported" && <p className="cmi-notification-device-status">This browser does not support device pop-up alerts. In-app alerts will still appear while the workspace is open.</p>}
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
