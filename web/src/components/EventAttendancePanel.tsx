import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarCheck, RefreshCw, Users } from "lucide-react";
import { CmiApiClient, CmiApiError, type EventDraftRecord, type EventCheckinRecord } from "../lib/cmi-api";
import { formatBranchDate } from "../lib/branch-time";
import { formatApplicationError } from "../lib/error-messages";

interface EventAttendancePanelProps {
  api: CmiApiClient;
  branchId: string;
  timeZone: string;
  event: EventDraftRecord;
  onClose: () => void;
  onSessionExpired: () => void;
}

function createRequestKey(): string {
  return crypto.randomUUID();
}

export function EventAttendancePanel({
  api,
  branchId,
  timeZone,
  event,
  onClose,
  onSessionExpired,
}: EventAttendancePanelProps) {
  const [attendance, setAttendance] = useState<EventCheckinRecord[]>([]);
  const [attendanceCount, setAttendanceCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attendeeName, setAttendeeName] = useState("");
  const [requestKey, setRequestKey] = useState(createRequestKey);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestVersion = useRef(0);
  const mutationInFlight = useRef(false);

  const load = useCallback(async () => {
    const requestId = ++requestVersion.current;
    setLoading(true);
    setError("");
    try {
      const result = await api.listEventAttendance(branchId, event.id);
      if (requestId === requestVersion.current) {
        setAttendance(result.data.attendance);
        setAttendanceCount(result.data.total_count);
      }
    } catch (cause) {
      if (requestId !== requestVersion.current) return;
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else setError(formatApplicationError(cause));
    } finally {
      if (requestId === requestVersion.current) setLoading(false);
    }
  }, [api, branchId, event.id, onSessionExpired]);

  useEffect(() => {
    setAttendance([]);
    setAttendanceCount(0);
    void load();
    return () => { requestVersion.current += 1; };
  }, [load]);

  const submit = async (formEvent: FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api.recordEventAttendance(branchId, event.id, {
        idempotency_key: requestKey,
        attendee_name: attendeeName.trim(),
      });
      setNotice(result.data.replayed
        ? "This attendance entry was already recorded. No duplicate was created."
        : "Attendance recorded successfully.");
      setAttendeeName("");
      setRequestKey(createRequestKey());
      await load();
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) onSessionExpired();
      else setError(formatApplicationError(cause));
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="cmi-panel cmi-event-attendance-panel" aria-label={"Attendance for " + event.title}>
      <div className="cmi-panel-heading">
        <div>
          <p className="cmi-eyebrow">STAFF-RECORDED ATTENDANCE</p>
          <h4>Attendance · {event.title}</h4>
          <p>Record people who attend. This does not create a public registration or a contact-directory record.</p>
        </div>
        <div className="cmi-operations-actions">
          <button className="cmi-button cmi-button-secondary" type="button" onClick={() => void load()} disabled={loading || saving}>
            <RefreshCw size={15} />Refresh
          </button>
          <button className="cmi-button cmi-button-secondary" type="button" onClick={onClose}>Close</button>
        </div>
      </div>

      {error && <div className="cmi-alert" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
      {notice && <div className="cmi-success-note" role="status">{notice}<button type="button" onClick={() => setNotice("")} aria-label="Dismiss notice">×</button></div>}

      <div className="cmi-registration-summary">
        <span><strong>{attendanceCount}</strong> recorded check-ins</span>
        <span>Latest 200 records · Times in {timeZone}</span>
      </div>

      {event.status === "published" && Date.parse(event.ends_at) > Date.now() && (
        <form className="cmi-form-grid cmi-operations-form" onSubmit={(eventForm) => void submit(eventForm)}>
          <label>Attendee full name
            <input value={attendeeName} onChange={(change) => { setAttendeeName(change.currentTarget.value); setRequestKey(createRequestKey()); }} minLength={2} maxLength={180} required placeholder="Enter attendee name" />
          </label>
          <div className="cmi-form-actions cmi-field-wide">
            <span className="cmi-scope-note">Only the attendee name snapshot and check-in audit details are saved.</span>
            <button type="submit" className="cmi-button cmi-button-primary" disabled={saving || loading || attendeeName.trim().length < 2}>
              <CalendarCheck size={15} />{saving ? "Recording…" : "Record attendance"}
            </button>
          </div>
        </form>
      )}

      <div className="cmi-registration-list-heading">
        <h5><Users size={16} /> Attendance log</h5>
        <span>Staff-controlled · Branch-scoped</span>
      </div>
      {loading ? <div className="cmi-loading" role="status">Loading attendance…</div> : (
        <div className="cmi-task-list cmi-operations-list">
          {attendance.map((item) => (
            <article className="cmi-task-row" key={item.id}>
              <div className="cmi-task-symbol"><CalendarCheck size={17} /></div>
              <div className="cmi-task-copy">
                <strong>{item.attendee_name_snapshot || "Attendee"}</strong>
                <p>Checked in {formatBranchDate(item.checked_in_at, timeZone)}</p>
              </div>
              <span className="cmi-task-status status-open">Present</span>
            </article>
          ))}
          {!attendance.length && <p className="cmi-detail-muted">No attendance has been recorded for this event yet.</p>}
        </div>
      )}
    </section>
  );
}
