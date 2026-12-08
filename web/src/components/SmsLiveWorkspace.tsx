import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, LockKeyhole, MessageSquareText, RefreshCw, ShieldCheck } from "lucide-react";
import { CmiApiClient, CmiApiError, type ContactRecord, type SmsLiveHistoryRecord, type SmsLiveStatusResult } from "../lib/cmi-api";
import { formatApplicationError } from "../lib/error-messages";

interface Props {
  branchId: string;
  api: CmiApiClient;
  onSessionExpired: () => void;
  canSend: boolean;
  canManageConsent: boolean;
}

function maskedPhone(value?: string | null): string {
  if (!value) return "number hidden";
  const digits = value.replace(/\D/g, "");
  if (digits.length < 7) return "number hidden";
  const countryPrefix = value.startsWith("+") ? "+" : "";
  return `${countryPrefix}${"•".repeat(Math.max(6, digits.length - 4))}${digits.slice(-4)}`;
}

export function SmsLiveWorkspace({ branchId, api, onSessionExpired, canSend, canManageConsent }: Props) {
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactId, setContactId] = useState("");
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [source, setSource] = useState<"verbal" | "written" | "digital" | "import_verified" | "contact_request">("verbal");
  const [evidence, setEvidence] = useState("");
  const [status, setStatus] = useState<SmsLiveStatusResult | null>(null);
  const [history, setHistory] = useState<SmsLiveHistoryRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const selected = contacts.find((contact) => contact.id === contactId) ?? null;

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [contactResult, statusResult, historyResult] = await Promise.all([
        api.listContacts(branchId, { limit: 100, search: search.trim() || undefined }),
        canSend ? api.getSmsLiveStatus(branchId) : Promise.resolve(null),
        canSend ? api.listSmsLiveHistory(branchId, 10) : Promise.resolve(null),
      ]);
      setContacts(contactResult.data);
      if (!contactId && contactResult.data[0]) setContactId(contactResult.data[0].id);
      if (statusResult) setStatus(statusResult.data);
      if (historyResult) setHistory(historyResult.data);
    } catch (e) {
      if (e instanceof CmiApiError && e.status === 401) onSessionExpired();
      else setError(formatApplicationError(e, "SMS workspace could not be loaded."));
    } finally { setBusy(false); }
  }, [api, branchId, canSend, contactId, onSessionExpired, search]);

  useEffect(() => { void refresh(); }, [refresh]);

  const consent = async (next: "opted_in" | "opted_out") => {
    if (!selected || saving) return;
    if (next === "opted_in" && evidence.trim().length < 4) {
      setError("Enter an evidence reference for this opt-in decision.");
      return;
    }
    setSaving(true); setError(""); setNotice("");
    try {
      await api.recordSmsConsent(branchId, selected.id, {
        status: next, source, evidence_reference: evidence.trim() || undefined,
      });
      setNotice(next === "opted_in" ? "Consent recorded. Live sending remains subject to production controls." : "Opt-out recorded. This contact is now suppressed from live SMS.");
      await refresh();
    } catch (e) {
      if (e instanceof CmiApiError && e.status === 401) onSessionExpired();
      else setError(formatApplicationError(e, "Consent could not be saved."));
    } finally { setSaving(false); }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || sending) return;
    if (selected.sms_consent_status !== "opted_in") { setError("Recorded SMS opt-in is required."); return; }
    if (!ready) { setError("Live SMS is locked until the production feature flag, sender ID, API key and callback secret are configured."); return; }
    setSending(true); setError(""); setNotice("");
    try {
      const result = await api.sendSmsLive(branchId, selected.id, message, crypto.randomUUID());
      setNotice(result.data.message); setMessage(""); await refresh();
    } catch (e) {
      if (e instanceof CmiApiError && e.status === 401) onSessionExpired();
      else setError(formatApplicationError(e, "SMS submission failed. If the result is unknown, check Arkesel history before retrying."));
    } finally { setSending(false); }
  };

  const ready = !!status?.live_enabled && !!status.sender_id_configured && !!status.api_key_configured &&
    !!status.api_key_accepted && !!status.sender_id_approved && !!status.callback_secret_configured;

  return (
    <div className="cmi-panel cmi-sms-live">
      <div className="cmi-panel-heading">
        <div><p className="cmi-eyebrow">COMMUNICATIONS · PRODUCTION CONTROLLED</p><h3>SMS messaging</h3>
          <p>Send one message at a time to a contact with recorded consent. Bulk campaigns are not available.</p></div>
        <span className="cmi-sms-sandbox-badge"><ShieldCheck size={14} /> Consent required</span>
      </div>
      {canSend && <div className="cmi-sms-sandbox-notice" role="status"><LockKeyhole size={18} /><div>
        <strong>{ready ? "Production configuration present" : "Live dispatch is locked"}</strong>
        <p>Feature flag: {status?.live_enabled ? "enabled" : "disabled"} · Sender ID: {status?.sender_id_configured ? "configured" : "missing"} · API key: {status?.api_key_accepted ? "verified" : status?.api_key_configured ? "not verified" : "missing"} · Sender approval: {status?.sender_id_approved ? "approved" : "not approved"} · Callback secret: {status?.callback_secret_configured ? "configured" : "missing"}</p>
        <p>Configuration presence does not prove sender-ID approval or handset delivery.</p>
      </div></div>}
      {error && <div className="cmi-sms-sandbox-feedback is-error" role="alert">{error}</div>}
      {notice && <div className="cmi-sms-sandbox-feedback is-success" role="status"><CheckCircle2 size={18} /><p>{notice}</p></div>}
      <div className="cmi-sms-live-contact">
        <label htmlFor="sms-live-search">Find contact</label>
        <div className="cmi-sms-live-search"><input id="sms-live-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or phone" />
          <button type="button" className="cmi-button cmi-button-secondary" onClick={() => void refresh()} disabled={busy}><RefreshCw size={14} /> Refresh</button></div>
        <label htmlFor="sms-live-contact">Contact</label>
        <select id="sms-live-contact" value={contactId} onChange={(e) => setContactId(e.target.value)}>
          <option value="">Choose a contact</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{[c.first_name, c.last_name].filter(Boolean).join(" ")} · {c.sms_consent_status ?? "unknown"}</option>)}
        </select>
        {selected && <p>Consent: <strong>{selected.sms_consent_status ?? "unknown"}</strong>{" · " + maskedPhone(selected.phone_e164) + " · the server uses the saved contact number"}</p>}
      </div>
      {canManageConsent && selected && <section className="cmi-sms-live-consent">
        <h4>Consent record</h4><p>Only record opt-in after the contact has clearly agreed to receive SMS. Opt-out blocks future sends.</p>
        <label htmlFor="sms-consent-source">Evidence source</label>
        <select id="sms-consent-source" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
          <option value="verbal">Verbal confirmation</option><option value="written">Written consent</option>
          <option value="digital">Digital form or message</option><option value="import_verified">Verified imported consent</option>
          <option value="contact_request">Contact requested opt-out</option>
        </select>
        <label htmlFor="sms-consent-evidence">Evidence reference (required for opt-in; no sensitive message content)</label>
        <input id="sms-consent-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={160} placeholder="e.g. consent form reference" />
        <div className="cmi-sms-live-actions">
          <button type="button" className="cmi-button cmi-button-primary" disabled={saving || source === "contact_request"} onClick={() => void consent("opted_in")}>Record opt-in</button>
          <button type="button" className="cmi-button cmi-button-secondary" disabled={saving} onClick={() => void consent("opted_out")}>Record opt-out</button>
        </div>
      </section>}
      {canSend && <form className="cmi-sms-sandbox-form" onSubmit={(e) => void submit(e)}>
        <label htmlFor="sms-live-message">Message <span>Maximum 320 characters · {Array.from(message).length}/320</span></label>
        <textarea id="sms-live-message" rows={4} maxLength={320} value={message} onChange={(e) => setMessage(e.target.value)} required />
        <div className="cmi-sms-sandbox-footer"><small>Single recipient · 10 sends per staff member per 15 minutes · 50 per branch per UTC day · No automatic retries. Inbound STOP/HELP is not configured; record opt-out requests here.</small>
          <button type="submit" className="cmi-button cmi-button-primary" disabled={sending || !ready || selected?.sms_consent_status !== "opted_in" || !message.trim()}><MessageSquareText size={15} /> {sending ? "Submitting…" : "Send SMS"}</button>
        </div>
      </form>}
      {canSend && <section className="cmi-sms-sandbox-history" aria-label="Recent live SMS delivery history">
        <div className="cmi-sms-sandbox-history-heading"><div><strong>Recent live messages</strong><p>Provider acceptance is not proof of delivery.</p></div></div>
        {history.length === 0 ? <p className="cmi-sms-sandbox-history-empty">No accepted live messages yet.</p> :
          <div className="cmi-sms-sandbox-history-list">{history.map((item) => <article className="cmi-sms-sandbox-history-item" key={item.id}>
            <div><strong>{item.delivery_status ?? "Awaiting callback"}</strong><small>{item.recipient_masked} · {new Date(item.submitted_at).toLocaleString("en-GH", { timeZone: "Africa/Accra" })}</small></div><code>{item.provider_message_id}</code>
          </article>)}</div>}
      </section>}
    </div>
  );
}
