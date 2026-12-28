import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CalendarDays,
  Globe,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  X,
  Users,
  ClipboardCheck,
} from "lucide-react";
import {
  CmiApiClient,
  CmiApiError,
  type EventDraftRecord,
} from "../lib/cmi-api";
import { hasCapability } from "../lib/capabilities";
import { formatBranchDate, toBranchLocalInput, branchLocalInputToIso } from "../lib/branch-time";
import { formatApplicationError } from "../lib/error-messages";
import { EventAssignmentsPanel } from "./EventAssignmentsPanel";
import { EventAttendancePanel } from "./EventAttendancePanel";
import { EventCloseoutPanel } from "./EventCloseoutPanel";

interface OperationsWorkspaceProps {
  branchId: string;
  timeZone: string;
  api: CmiApiClient;
  session: import("../lib/cmi-api").StaffSession;
  onSessionExpired: () => void;
}

function shortText(value: string, max = 150): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > max ? normalized.slice(0, max - 1) + "…" : normalized;
}

function errorMessage(error: unknown): string {
  return formatApplicationError(error);
}

function branchDayKey(value: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function nextBranchDays(timeZone: string): Array<{ key: string; weekday: string; day: string }> {
  const [year, month, day] = branchDayKey(new Date(), timeZone).split("-").map(Number);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day + index, 12));
    return {
      key: date.toISOString().slice(0, 10),
      weekday: new Intl.DateTimeFormat("en-GH", { weekday: "short", timeZone: "UTC" }).format(date),
      day: new Intl.DateTimeFormat("en-GH", { day: "numeric", timeZone: "UTC" }).format(date),
    };
  });
}

export function OperationsWorkspace({
  branchId,
  timeZone,
  api,
  session,
  onSessionExpired,
}: OperationsWorkspaceProps) {
  const [events, setEvents] = useState<EventDraftRecord[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [selectedEventDay, setSelectedEventDay] = useState<string | null>(() => branchDayKey(new Date(), timeZone));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [flyerFile, setFlyerFile] = useState<File | null>(null);
  const [flyerPreview, setFlyerPreview] = useState<string | null>(null);
  const [existingFlyerUrl, setExistingFlyerUrl] = useState<string | null>(null);
  const [assignmentEvent, setAssignmentEvent] = useState<EventDraftRecord | null>(null);
  const [attendanceEvent, setAttendanceEvent] = useState<EventDraftRecord | null>(null);
  const [closeoutEvent, setCloseoutEvent] = useState<EventDraftRecord | null>(null);
  const loadVersion = useRef(0);
  const flyerPreviewRequest = useRef(0);
  const mutationInFlight = useRef(false);
  const pullStartY = useRef<number | null>(null);

  useEffect(() => {
    if (!flyerFile) { setFlyerPreview(null); return; }
    const preview = URL.createObjectURL(flyerFile);
    setFlyerPreview(preview);
    return () => URL.revokeObjectURL(preview);
  }, [flyerFile]);

  const canRead = hasCapability(session, "event.read.scoped", branchId);

  const canCheckIn = hasCapability(session, "event.checkin.scoped", branchId);
  const canSubmitCloseout = hasCapability(session, "event.closeout.submit", branchId);
  const canReviewCloseout = hasCapability(session, "event.closeout.review", branchId);

  const canManage = hasCapability(session, "event.manage.scoped", branchId);

  const loadRecords = useCallback(async () => {
    const requestId = ++loadVersion.current;
    setError("");
    if (!canRead) {
      setEvents([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const result = await api.listEventDrafts(branchId, { limit: 50, offset: 0 });
      if (requestId !== loadVersion.current) return;
      setEvents(result.data);
    } catch (cause) {
      if (requestId !== loadVersion.current) return;
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
      } else {
        setError(errorMessage(cause));
      }
    } finally {
      if (requestId === loadVersion.current) setLoading(false);
    }
  }, [api, branchId, canRead, onSessionExpired]);

  useEffect(() => {
    void loadRecords();
    return () => { loadVersion.current += 1; };
  }, [loadRecords]);

  const beginCreate = () => {
    flyerPreviewRequest.current += 1;
    setEditingId(null);
    setFlyerFile(null);
    setExistingFlyerUrl(null);
    setShowForm(true);
    setError("");
    setNotice("");
  };

  const beginEdit = (id: string) => {
    const previewRequestId = ++flyerPreviewRequest.current;
    setEditingId(id);
    setFlyerFile(null);
    setExistingFlyerUrl(null);
    const event = events.find((item) => item.id === id);
    if (event?.flyer_mime_type) {
      void api.getEventFlyerPreview(branchId, id).then((result) => {
        if (previewRequestId === flyerPreviewRequest.current) setExistingFlyerUrl(result.data.signed_url);
      }).catch((cause: unknown) => {
        if (previewRequestId !== flyerPreviewRequest.current) return;
        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
        setExistingFlyerUrl(null);
      });
    }
    setShowForm(true);
    setError("");
    setNotice("");
  };

  const cancelEdit = () => {
    flyerPreviewRequest.current += 1;
    setEditingId(null);
    setFlyerFile(null);
    setExistingFlyerUrl(null);
    setShowForm(false);
  };

  const deleteRecord = async (id: string, title: string, status: EventDraftRecord["status"]) => {
    if (!canManage || mutationInFlight.current || saving || deletingId) return;
    const actionLabel = status === "draft" ? "Delete this private draft" : "Cancel this published event";
    if (!window.confirm(`${actionLabel}: “${title}”? The event will leave the active list, while registrations, attendance and audit history remain retained.`)) return;
    mutationInFlight.current = true;
    setDeletingId(id);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api.cancelEventDraft(branchId, id);
      setNotice(status === "draft"
        ? "Event draft deleted from the active list. Its record and audit history were retained."
        : "Published event cancelled and removed from the active list. Its attendance and audit history were retained.");
      await loadRecords();
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else setError(errorMessage(cause));
    } finally {
      mutationInFlight.current = false;
      setDeletingId(null);
      setSaving(false);
    }
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutationInFlight.current || !canManage || saving) return;
    const form = new FormData(event.currentTarget);
    mutationInFlight.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
        const start = branchLocalInputToIso(String(form.get("starts_at") ?? ""), timeZone);
        const end = branchLocalInputToIso(String(form.get("ends_at") ?? ""), timeZone);
        if (!start || !end) throw new Error("Enter valid start and end times in the selected local time zone.");
        if (Date.parse(end) <= Date.parse(start)) throw new Error("The event end must be later than its start.");
        const input = {
          title: String(form.get("title") ?? "").trim(),
          description: String(form.get("description") ?? "").trim() || null,
          starts_at: start,
          ends_at: end,
          timezone: timeZone,
          location: String(form.get("location") ?? "").trim() || null,
        };
        let savedEventId = editingId;
        if (editingId) {
          await api.updateEventDraft(branchId, editingId, input);
        } else {
          const created = await api.createEventDraft({ branch_id: branchId, ...input });
          savedEventId = created.data.id;
        }
        const selectedFlyer = flyerFile;
        if (savedEventId && selectedFlyer instanceof File && selectedFlyer.size > 0) {
          try {
            await api.uploadEventFlyer(branchId, savedEventId, selectedFlyer);
          } catch (uploadError) {
            await loadRecords();
            setEditingId(savedEventId);
            throw uploadError;
          }
        }
      setEditingId(null);
      setFlyerFile(null);
      setExistingFlyerUrl(null);
      setShowForm(false);
      setNotice("Event details saved. Any attached flyer remains private to authorised staff.");
      await loadRecords();
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) {
        onSessionExpired();
      } else {
        setError(errorMessage(cause));
      }
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  };

  const editingEvent = events.find((item) => item.id === editingId);
  const cancelledEventCount = events.filter((item) => item.status === "cancelled").length;
  const dateStrip = nextBranchDays(timeZone);
  const visibleEvents = events.filter((item) => {
    const matchesStatus = showCancelled ? item.status === "cancelled" : item.status !== "cancelled";
    const matchesDay = !selectedEventDay ||
      (branchDayKey(item.starts_at, timeZone) <= selectedEventDay && branchDayKey(item.ends_at, timeZone) >= selectedEventDay);
    return matchesStatus && matchesDay;
  });

  return (
    <div className="cmi-operations-workspace"
      onTouchStart={(event) => { pullStartY.current = window.scrollY <= 0 ? event.touches[0]?.clientY ?? null : null; }}
      onTouchEnd={(event) => {
        const startY = pullStartY.current; pullStartY.current = null;
        const endY = event.changedTouches[0]?.clientY;
        if (startY !== null && endY !== undefined && endY - startY >= 72 && window.scrollY <= 0 && !loading && !saving) void loadRecords();
      }}
      onTouchCancel={() => { pullStartY.current = null; }}>
      <section className="cmi-panel">
        <div className="cmi-panel-heading cmi-operations-heading">
          <div>
            <p className="cmi-eyebrow">MINISTRY OPERATIONS</p>
            <h3>Events</h3>
            <p>Manage public event details, assigned teams, staff attendance and event closeout. Your assigned workspace is applied automatically.</p>
            <small className="cmi-operations-timezone">All dates and times are shown in {timeZone}.</small>
          </div>
          <div className="cmi-operations-actions">
            {canManage && <button className="cmi-button cmi-button-primary" type="button" onClick={beginCreate} disabled={saving}><Plus size={15} />New event</button>}
          </div>
          {canRead && (
            <>
              <div className="cmi-event-date-strip" role="group" aria-label="Choose event date">
                <button type="button" className={!selectedEventDay ? "active" : ""} aria-pressed={!selectedEventDay} onClick={() => setSelectedEventDay(null)}>All dates</button>
                {dateStrip.map((day) => (
                  <button type="button" key={day.key} className={selectedEventDay === day.key ? "active" : ""}
                    aria-pressed={selectedEventDay === day.key} onClick={() => setSelectedEventDay(day.key)}>
                    <span>{day.weekday}</span><strong>{day.day}</strong>
                  </button>
                ))}
              </div>
              <div className="cmi-event-list-filter" role="group" aria-label="Event list filter">
                <button type="button" className={!showCancelled ? "active" : ""} aria-pressed={!showCancelled}
                  onClick={() => setShowCancelled(false)}>Active events <span>{events.length - cancelledEventCount}</span></button>
                <button type="button" className={showCancelled ? "active" : ""} aria-pressed={showCancelled}
                  onClick={() => setShowCancelled(true)}>Cancelled <span>{cancelledEventCount}</span></button>
              </div>
            </>
          )}
        </div>

        {!canRead && (
          <div className="cmi-operations-prerequisite">
            <ShieldCheck size={19} />
            <div><strong>Record listing is not granted</strong><p>Your account may create the permitted draft type, but it does not have the separate read capability required to list existing records.</p></div>
          </div>
        )}

        {error && <div className="cmi-alert" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="cmi-success-note" role="status">{notice}<button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice">×</button></div>}

        {showForm && canManage && (
          <form className="cmi-form-grid cmi-operations-form" onSubmit={(event) => void save(event)} key={"events:" + (editingId ?? "new")}>
            <>
                <label>Event title<input name="title" required minLength={2} maxLength={220} defaultValue={editingEvent?.title ?? ""} placeholder="e.g. Sunday evangelism outreach" /></label>
                <label>Location<input name="location" maxLength={250} defaultValue={editingEvent?.location ?? ""} placeholder="Venue or meeting point" /></label>
                <label>Starts at ({timeZone})<input name="starts_at" type="datetime-local" required defaultValue={toBranchLocalInput(editingEvent?.starts_at, timeZone)} /></label>
                <label>Ends at ({timeZone})<input name="ends_at" type="datetime-local" required defaultValue={toBranchLocalInput(editingEvent?.ends_at, timeZone)} /></label>
                <label className="cmi-field-wide">Description<textarea name="description" rows={3} maxLength={12000} defaultValue={editingEvent?.description ?? ""} placeholder="Purpose, audience and instructions for staff." /></label>
                <div className="cmi-field-wide cmi-event-flyer-field">
                  <label htmlFor="cmi-event-flyer">Event flyer <span className="cmi-field-optional">Optional</span></label>
                  <input id="cmi-event-flyer" name="flyer" type="file" accept="image/jpeg,image/png,image/webp"
                    onChange={(change) => { setFlyerFile(change.currentTarget.files?.[0] ?? null); setExistingFlyerUrl(null); }} />
                  <small>JPEG, PNG or WebP. Maximum file size: 5 MB. The flyer remains private to authorised staff.</small>
                  {(flyerPreview || existingFlyerUrl) && <div className="cmi-flyer-preview"><img src={flyerPreview ?? existingFlyerUrl ?? ""} alt="Event flyer preview" /><span>{flyerFile?.name ?? "Current event flyer"}</span></div>}
                  {editingEvent?.flyer_mime_type && !flyerFile && !existingFlyerUrl && <small>Existing flyer attached. Preview is being prepared or is temporarily unavailable.</small>}
                  {flyerFile && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setFlyerFile(null); setExistingFlyerUrl(null); }}>Remove selected image</button>}
                  {editingEvent?.flyer_mime_type && <button type="button" className="cmi-button cmi-button-secondary" disabled={saving}
                    onClick={() => void (async () => {
                      if (mutationInFlight.current) return;
                      mutationInFlight.current = true;
                      setSaving(true);
                      setError("");
                      try {
                        await api.removeEventFlyer(branchId, editingEvent.id);
                        setExistingFlyerUrl(null);
                        await loadRecords();
                        setNotice("The event flyer has been removed.");
                      } catch (cause) {
                        if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
                        else setError(errorMessage(cause));
                      } finally {
                        mutationInFlight.current = false;
                        setSaving(false);
                      }
                    })()}>Remove current flyer</button>}
                </div>
                <p className="cmi-field-wide cmi-scope-note">The server saves this as a private event draft. Public event discovery is separate from staff-recorded attendance.</p>
            </>
            <div className="cmi-form-actions cmi-field-wide">
              <button type="button" className="cmi-button cmi-button-secondary" onClick={cancelEdit} disabled={saving}><X size={15} />Cancel</button>
              <button type="submit" className="cmi-button cmi-button-primary" disabled={saving}>{saving ? "Saving…" : editingId ? "Save changes" : "Save private draft"}</button>
            </div>
          </form>
        )}

        {loading && <div className="cmi-loading" role="status">Loading authorised records…</div>}

        {canRead && !loading && (
          <div className="cmi-task-list cmi-operations-list">
            {visibleEvents.map((item) => (
              <article className="cmi-task-row cmi-operations-event-row" key={item.id}>
                <div className="cmi-task-symbol"><CalendarDays size={18} /></div>
                <div className="cmi-task-copy"><strong>{item.title}</strong><p>{formatBranchDate(item.starts_at, timeZone)} – {formatBranchDate(item.ends_at, timeZone)}{item.location ? " · " + item.location : ""}</p><small>{shortText(item.description ?? "No description added.")}</small></div>
                <span className="cmi-task-status status-open">{item.status === "draft" ? "Private draft" : item.status === "completed" ? "Completed" : item.status === "cancelled" ? "Cancelled" : "Published event"}</span>
                {(canManage && item.status !== "cancelled"
                  || (canCheckIn && item.status === "published" && Date.parse(item.ends_at) > Date.now())
                  || ((canSubmitCloseout || canReviewCloseout)
                    && (item.status === "published" || item.status === "completed")
                    && Date.parse(item.ends_at) <= Date.now())) && (
                <div className="cmi-operations-card-actions" role="group" aria-label={"Actions for " + item.title}>
                {canManage && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setAssignmentEvent(item)} aria-label={"Manage assignments for " + item.title}><Users size={14} />Assignments</button>}
                {canCheckIn && item.status === "published" && Date.parse(item.ends_at) > Date.now() && (
                  <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setAttendanceEvent(item)} aria-label={"Record attendance for " + item.title}><CalendarDays size={14} />Attendance</button>
                )}
                {(canSubmitCloseout || canReviewCloseout) && (item.status === "published" || item.status === "completed") && Date.parse(item.ends_at) <= Date.now() && (
                  <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setCloseoutEvent(item)} aria-label={"Open closeout for " + item.title}><ClipboardCheck size={14} />Closeout</button>
                )}
                {canManage && item.status === "draft" && (
                  <button type="button" className="cmi-button cmi-button-primary" disabled={saving || Date.parse(item.ends_at) <= Date.now()} onClick={() => void (async () => {
                    if (mutationInFlight.current || !window.confirm("Publish " + item.title + " on the public Events page? Visitors will be able to see its public details.")) return;
                    mutationInFlight.current = true;
                    setSaving(true); setError(""); setNotice("");
                    try {
                      await api.publishEvent(branchId, item.id);
                      setNotice("Event published on the public Events page.");
                      await loadRecords();
                    } catch (cause) {
                      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
                      else setError(errorMessage(cause));
                    } finally {
                      mutationInFlight.current = false;
                      setSaving(false);
                    }
                  })()}><Globe size={14} />Publish publicly</button>
                )}
                {canManage && (item.status === "draft" || item.status === "published") && Date.parse(item.ends_at) > Date.now() && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => beginEdit(item.id)} aria-label={"Edit " + item.title}><Pencil size={14} />Edit</button>}
                {canManage && (item.status === "draft" || item.status === "published") && (
                  <button type="button" className="cmi-button cmi-button-danger"
                    onClick={() => void deleteRecord(item.id, item.title, item.status)}
                    disabled={deletingId !== null}
                    aria-label={item.status === "draft" ? "Delete draft " + item.title : "Cancel event " + item.title}>
                    {deletingId === item.id ? "Removing…" : <><Trash2 size={14} />{item.status === "draft" ? "Delete draft" : "Cancel event"}</>}
                  </button>
                )}
                </div>
                )}
              </article>
            ))}
            {!visibleEvents.length && (
              <div className="cmi-event-empty" role="status">
                <CalendarDays size={24} />
                <strong>{showCancelled ? "No cancelled events" : "No events planned"}</strong>
                <p>{showCancelled ? "Cancelled events will appear here for reference." : "Create an event to assign a team, take attendance and close it out afterwards."}</p>
                {!showCancelled && canManage && <button type="button" className="cmi-button cmi-button-primary" onClick={beginCreate}><Plus size={15} />Create event</button>}
              </div>
            )}
          </div>
        )}

        {canManage && assignmentEvent && (
          <EventAssignmentsPanel
            key={assignmentEvent.id}
            api={api}
            branchId={branchId}
            timeZone={timeZone}
            event={assignmentEvent}
            onClose={() => setAssignmentEvent(null)}
            onSessionExpired={onSessionExpired}
          />
        )}

        {canCheckIn && attendanceEvent && (
          <EventAttendancePanel
            key={attendanceEvent.id}
            api={api}
            branchId={branchId}
            timeZone={timeZone}
            event={attendanceEvent}
            onClose={() => setAttendanceEvent(null)}
            onSessionExpired={onSessionExpired}
          />
        )}

        {(canSubmitCloseout || canReviewCloseout) && closeoutEvent && (
          <EventCloseoutPanel
            key={closeoutEvent.id}
            api={api}
            branchId={branchId}
            timeZone={timeZone}
            event={closeoutEvent}
            currentStaffId={session.user.id}
            canSubmit={canSubmitCloseout}
            canReview={canReviewCloseout}
            onClose={() => setCloseoutEvent(null)}
            onSessionExpired={onSessionExpired}
          />
        )}

        {!canRead && !canManage && <div className="cmi-empty-state"><ShieldCheck size={22} /><strong>This module is not authorised for your account.</strong><p>The sidebar is permission-driven. Ask an administrator to review your staff-role permissions.</p></div>}
      </section>
    </div>
  );
}
