import { useEffect, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  CalendarClock,
  Check,
  Clock3,
  FileText,
  MessageCircle,
  MessageSquareText,
  Phone,
  PhoneCall,
  Plus,
  Pencil,
  RefreshCw,
  Save,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { CmiApiError } from "../lib/cmi-api";
import { formatApplicationError } from "../lib/error-messages";
import { branchLocalInputToIso } from "../lib/branch-time";
import { normalizeContactPhoneNumber } from "../lib/contact-phone";
import type {
  ContactAssignmentHistoryRecord,
  ContactInteraction,
  ContactInteractionCreateInput,
  ContactFollowUpReport,
  ContactFollowUpReportCreateInput,
  ContactNote,
  ContactRecord,
  ContactUpdateInput,
  StaffDirectoryEntry,
  TeamRecord,
  CmiApiClient,
} from "../lib/cmi-api";

interface ContactDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  timeZone: string;
  staffName: string;
  contact: ContactRecord;
  api: CmiApiClient;
  canReadIdentity: boolean;
  canUpdateContact: boolean;
  canUpdateContactIdentity: boolean;
  canUpdatePrivateFields: boolean;
  canReadNotes: boolean;
  canCreateNotes: boolean;
  canRecordInteraction: boolean;
  canManageSmsConsent: boolean;
  canCreateFollowUp: boolean;
  canAssignContact: boolean;
  staffMembers: StaffDirectoryEntry[];
  teams: TeamRecord[];
  onCreateFollowUp: (contact: ContactRecord) => void;
  onContactUpdated: (contact: ContactRecord) => void;
  onSessionExpired: () => void;
}

function formatDate(value: string | null | undefined, timeZone: string): string {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-GH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);
}

function actionErrorMessage(error: unknown): string {
  if (error instanceof CmiApiError && error.status === 403) {
    return "This contact or part of its history is not available within your current access scope. Refresh the workspace before continuing.";
  }
  if (error instanceof CmiApiError && error.status === 0) {
    return "We could not confirm whether this action was saved. Refresh the record before trying again to avoid a duplicate entry.";
  }
  return formatApplicationError(error, "We could not update this contact. Refresh the record and try again.");
}
function displayContactName(contact: ContactRecord): string {
  return contact.preferred_name?.trim() ||
    [contact.first_name, contact.last_name].filter(Boolean).join(" ");
}

function nativeSmsComposerHref(phone: string, message: string): string {
  const isAppleMobile = typeof navigator !== "undefined" && (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
  return `sms:${phone}${isAppleMobile ? "&" : "?"}body=${encodeURIComponent(message)}`;
}

function interactionLabel(value: ContactInteraction["interaction_type"]): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const CONTACT_OUTCOME_LABELS: Record<string, string> = {
  connected: "Contact made",
  answered: "Answered",
  no_answer: "No response",
  follow_up_required: "Further follow-up needed",
  visit_completed: "Visit completed",
  not_interested: "Not interested",
  other: "Other",
};

function outcomeLabel(value: string | null | undefined): string {
  if (!value) return "Not recorded";
  return CONTACT_OUTCOME_LABELS[value] ??
    value.replaceAll("_", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

const CONTACT_ASSIGNABLE_DIRECT_ROLE_CODES = new Set([
  "admin_pastor", "coordinator", "field_worker", "follow_up_volunteer",
]);

function isEligibleContactAssignee(member: StaffDirectoryEntry): boolean {
  const now = Date.now();
  return member.account_status === "active" && member.roles.some((role) => {
    const startsAt = Date.parse(role.starts_at);
    const endsAt = role.ends_at ? Date.parse(role.ends_at) : Number.POSITIVE_INFINITY;
    return CONTACT_ASSIGNABLE_DIRECT_ROLE_CODES.has(role.code) &&
      Number.isFinite(startsAt) && startsAt <= now &&
      (!role.ends_at || (Number.isFinite(endsAt) && endsAt > now));
  });
}

function teamHasEligibleContactLeader(team: TeamRecord): boolean {
  return team.is_active && team.has_eligible_contact_leader === true;
}

export function ContactDetailDialog({
  open,
  onOpenChange,
  branchId,
  timeZone,
  staffName,
  contact: initialContact,
  api,
  canReadIdentity,
  canUpdateContact,
  canUpdateContactIdentity,
  canUpdatePrivateFields,
  canReadNotes,
  canCreateNotes,
  canRecordInteraction,
  canManageSmsConsent,
  canCreateFollowUp,
  canAssignContact,
  staffMembers,
  teams,
  onCreateFollowUp,
  onContactUpdated,
  onSessionExpired,
}: ContactDetailDialogProps) {
  const [contact, setContact] = useState(initialContact);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [interactions, setInteractions] = useState<ContactInteraction[]>([]);
  const [assignmentHistory, setAssignmentHistory] = useState<ContactAssignmentHistoryRecord[]>([]);
  const [followUpReports, setFollowUpReports] = useState<ContactFollowUpReport[]>([]);
  const [showFollowUpReportForm, setShowFollowUpReportForm] = useState(false);
  const [savingFollowUpReport, setSavingFollowUpReport] = useState(false);
  const followUpReportRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  const noteRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  const interactionRequest = useRef<{ fingerprint: string; id: string; occurredAt: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [smsDraft, setSmsDraft] = useState("");
  const [smsConsentDecision, setSmsConsentDecision] = useState<"" | "opted_in" | "opted_out">("");
  const [smsConsentSource, setSmsConsentSource] = useState<"verbal" | "written" | "digital" | "import_verified" | "contact_request">("verbal");
  const [smsConsentEvidence, setSmsConsentEvidence] = useState("");
  const [savingSmsConsent, setSavingSmsConsent] = useState(false);
  const [showInteractionForm, setShowInteractionForm] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [savingInteraction, setSavingInteraction] = useState(false);
  const [savingAssignment, setSavingAssignment] = useState(false);
  const [deletingAssignmentId, setDeletingAssignmentId] = useState<string | null>(null);
  const [assignmentDeletionReason, setAssignmentDeletionReason] = useState("");
  const [savingAssignmentDeletion, setSavingAssignmentDeletion] = useState(false);
  const [editingContact, setEditingContact] = useState(false);
  const [savingContact, setSavingContact] = useState(false);
  const [assignmentTarget, setAssignmentTarget] = useState("");
  const [assignmentReason, setAssignmentReason] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const identityVisible = canReadIdentity && !contact.identity_redacted;
  const assignedToCurrentStaff = contact.current_assignment?.assigned_to_me === true ||
    contact.current_followup_assignment?.assigned_to_me === true;
  const nativePhoneNumber = identityVisible && typeof contact.phone_e164 === "string" &&
    /^\+[1-9][0-9]{7,14}$/.test(contact.phone_e164) ? contact.phone_e164 : null;
  const canInitiateNativeContact = assignedToCurrentStaff && Boolean(nativePhoneNumber);
  const defaultSmsMessage = `Hello ${displayContactName(contact) || "there"}, this is ${staffName || "a member of the PCG Missions team"}. I am following up to see how you are doing and whether there is anything I can assist you with. Please let me know a convenient time to talk. Thank you.`;
  const smsMessage = smsDraft.trim() || defaultSmsMessage;

  useEffect(() => {
    setContact(initialContact);
  }, [initialContact]);

  useEffect(() => {
    setSmsDraft("");
  }, [contact.id]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setLoadError("");
    setActionError("");
    setNotice("");

    // Clear the previous record's private history before requesting this contact.
    setNotes([]);
    setInteractions([]);
    setAssignmentHistory([]);
    setFollowUpReports([]);
    setShowFollowUpReportForm(false);
    setShowInteractionForm(false);
    setDeletingAssignmentId(null);
    setAssignmentDeletionReason("");
    setNoteBody("");

    const noteRequest = canReadNotes
      ? api.listContactNotes(branchId, initialContact.id)
      : Promise.resolve({ data: [] as ContactNote[], request_id: "" });
    void Promise.allSettled([
      api.getContact(branchId, initialContact.id),
      noteRequest,
      api.listContactInteractions(branchId, initialContact.id),
      api.listContactAssignmentHistory(branchId, initialContact.id),
      api.listContactFollowUpReports(branchId, initialContact.id),
    ]).then(([contactResult, noteResult, interactionResult, assignmentHistoryResult, reportResult]) => {
      if (!current) return;
      if (contactResult.status === "rejected") {
        const error = contactResult.reason;
        if (error instanceof CmiApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        setLoadError(actionErrorMessage(error));
        setNotes([]);
        setInteractions([]);
        setAssignmentHistory([]);
        setFollowUpReports([]);
        return;
      }
      setContact(contactResult.value.data);

      if (noteResult.status === "fulfilled") {
        setNotes(noteResult.value.data);
      } else {
        setNotes([]);
        const error = noteResult.reason;
        if (error instanceof CmiApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        setLoadError(actionErrorMessage(error));
      }

      if (interactionResult.status === "fulfilled") {
        setInteractions(interactionResult.value.data);
      } else {
        setInteractions([]);
        const error = interactionResult.reason;
        if (error instanceof CmiApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        setLoadError((previous) => previous || actionErrorMessage(error));
      }

      if (assignmentHistoryResult.status === "fulfilled") {
        setAssignmentHistory(assignmentHistoryResult.value.data);
      } else {
        setAssignmentHistory([]);
        const error = assignmentHistoryResult.reason;
        if (error instanceof CmiApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        setLoadError((previous) => previous || actionErrorMessage(error));
      }

      if (reportResult.status === "fulfilled") {
        setFollowUpReports(reportResult.value.data);
      } else {
        setFollowUpReports([]);
        const error = reportResult.reason;
        if (error instanceof CmiApiError && error.status === 401) {
          onSessionExpired();
          return;
        }
        setLoadError((previous) => previous || actionErrorMessage(error));
      }
    }).finally(() => {
      if (current) setLoading(false);
    });

    return () => { current = false; };
  }, [api, branchId, canReadNotes, initialContact.id, onSessionExpired, open, refreshKey]);

  const updateContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canUpdateContact || savingContact) return;
    const form = new FormData(event.currentTarget);
    const firstName = String(form.get("first_name") ?? "").trim();
    const phoneInput = canUpdateContactIdentity ? String(form.get("phone") ?? "").trim() : undefined;
    const phone = phoneInput ? normalizeContactPhoneNumber(phoneInput) : phoneInput;
    const email = canUpdateContactIdentity ? String(form.get("email") ?? "").trim() : undefined;
    if (!firstName) {
      setActionError("Enter the contact's first name.");
      return;
    }
    if (phoneInput && !phone) {
      setActionError("Enter a Ghanaian number such as 024 123 4567, or an international number such as +233 24 123 4567.");
      return;
    }
    const input: ContactUpdateInput = {
      first_name: firstName,
      last_name: String(form.get("last_name") ?? "").trim() || null,
      preferred_name: String(form.get("preferred_name") ?? "").trim() || null,
      ...(canUpdatePrivateFields ? {
        age_range: String(form.get("age_range") ?? "").trim() || null,
        preferred_language: String(form.get("preferred_language") ?? "").trim() || null,
      } : {}),
      ...(canUpdateContactIdentity ? {
        phone_e164: phone || null,
        phone_display: phoneInput || null,
        email_normalized: email || null,
      } : {}),
    };
    setSavingContact(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.updateContact(branchId, contact.id, input);
      setContact(result.data);
      onContactUpdated(result.data);
      setEditingContact(false);
      setNotice("Contact details updated.");
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingContact(false);
    }
  };

  const createNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = noteBody.trim();
    if (!canCreateNotes || !body || savingNote) return;
    const fingerprint = JSON.stringify({ branchId, contactId: contact.id, body });
    if (!noteRequest.current || noteRequest.current.fingerprint !== fingerprint) {
      noteRequest.current = { fingerprint, id: crypto.randomUUID() };
    }
    setSavingNote(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.createContactNote(branchId, contact.id, { body }, noteRequest.current.id);
      setNotes((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)]);
      noteRequest.current = null;
      setNoteBody("");
      setNotice(result.idempotent_replay
        ? "This note was already saved. No duplicate was created."
        : "Note saved.");
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingNote(false);
    }
  };

  const assignContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = assignmentReason.trim();
    if (!canAssignContact || !assignmentTarget || reason.length < 10 || reason.length > 500 || savingAssignment) return;
    setSavingAssignment(true);
    setActionError("");
    setNotice("");
    try {
      const [targetType, targetId] = assignmentTarget.split(":", 2);
      if (!targetId || (targetType !== "staff" && targetType !== "team")) {
        throw new TypeError("Choose a valid staff member or team.");
      }
      await api.assignContact(branchId, contact.id, targetType === "staff"
        ? { assignee_profile_id: targetId, reason }
        : { team_id: targetId, reason });
      setAssignmentTarget("");
      setAssignmentReason("");
      setNotice("Contact assignment updated.");
      setRefreshKey((value) => value + 1);
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingAssignment(false);
    }
  };

  const deleteAssignment = async (event: FormEvent<HTMLFormElement>, assignmentId: string) => {
    event.preventDefault();
    const reason = assignmentDeletionReason.trim();
    if (!canAssignContact || reason.length < 10 || reason.length > 500 || savingAssignmentDeletion) return;
    const confirmed = window.confirm(
      "Permanently delete this contact assignment? The contact and follow-up records will remain, and open work will return to the unassigned management queue. This cannot be undone.",
    );
    if (!confirmed) return;
    setSavingAssignmentDeletion(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.deleteContactAssignment(branchId, contact.id, assignmentId, reason);
      setDeletingAssignmentId(null);
      setAssignmentDeletionReason("");
      setNotice(
        typeof result.data.unassigned_task_count !== "number"
          ? "Assignment deleted. The open-task count could not be confirmed; refresh Follow-up to review the management queue. Contact and historical follow-up records were retained."
          : result.data.unassigned_task_count > 0
            ? `Assignment permanently deleted. ${result.data.unassigned_task_count} open follow-up task(s) returned to the unassigned management queue. Historical task records were retained.`
            : "Assignment permanently deleted. No open follow-up tasks needed to return to the management queue; contact and historical records were retained.",
      );
      setRefreshKey((value) => value + 1);
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingAssignmentDeletion(false);
    }
  };

  const createFollowUpReport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canRecordInteraction || !contact.can_write_followup_report || savingFollowUpReport) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const rawNextAction = String(form.get("next_action_at") ?? "");
    const nextActionIso = rawNextAction ? branchLocalInputToIso(rawNextAction, timeZone) : null;
    const nextActionDate = nextActionIso ? new Date(nextActionIso) : null;
    const nextAction = String(form.get("next_action") ?? "").trim();
    const outcomeCode = String(form.get("outcome_code") ?? "other") as ContactFollowUpReportCreateInput["outcome_code"];
    if (rawNextAction && !nextActionIso) {
      setActionError("Enter a valid date and time in the branch timezone shown below. This local time does not depend on your device timezone.");
      return;
    }
    if (Boolean(nextAction) !== Boolean(nextActionDate)) {
      setActionError("A next action and its due date must be entered together. PCG Missions will create the task automatically.");
      return;
    }
    if ((outcomeCode === "no_answer" || outcomeCode === "follow_up_required") && !nextAction) {
      setActionError("For no response or further follow-up, record the next action and when it is due.");
      return;
    }
    const reportBody = String(form.get("report_body") ?? "").trim();
    if (reportBody.length < 20) {
      setActionError("Write at least 20 characters so the report is useful to the team.");
      return;
    }
    const input: ContactFollowUpReportCreateInput = {
      interaction_type: String(form.get("interaction_type") ?? "call") as ContactFollowUpReportCreateInput["interaction_type"],
      outcome_code: outcomeCode,
      report_body: reportBody,
      next_action: nextAction || null,
      next_action_at: nextActionIso,
    };
    const fingerprint = JSON.stringify(input);
    if (!followUpReportRequest.current || followUpReportRequest.current.fingerprint !== fingerprint) {
      followUpReportRequest.current = { fingerprint, id: crypto.randomUUID() };
    }
    setSavingFollowUpReport(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.createContactFollowUpReport(
        branchId, contact.id, input, followUpReportRequest.current.id,
      );
      setFollowUpReports((current) => [
        result.data,
        ...current.filter((item) => item.id !== result.data.id),
      ]);
      followUpReportRequest.current = null;
      setShowFollowUpReportForm(false);
      setNotice(result.data.followup_task_id
        ? "Report saved. The next action is now an assigned follow-up task with a scheduled reminder."
        : "Follow-up report submitted. Permitted staff have been notified.");
      formElement.reset();
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingFollowUpReport(false);
    }
  };

  const saveSmsConsent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageSmsConsent || !nativePhoneNumber || !smsConsentDecision || savingSmsConsent) return;
    const evidence = smsConsentEvidence.trim();
    if (smsConsentDecision === "opted_in" && evidence.length < 4) {
      setActionError("Record an evidence reference of at least 4 characters before confirming opt-in.");
      return;
    }
    if (evidence.length > 160) {
      setActionError("The consent evidence reference must be 160 characters or fewer.");
      return;
    }
    if (smsConsentDecision === "opted_in" && smsConsentSource === "contact_request") {
      setActionError("A contact-request source can only be used to record an opt-out.");
      return;
    }
    setSavingSmsConsent(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.recordSmsConsent(branchId, contact.id, {
        status: smsConsentDecision,
        source: smsConsentSource,
        evidence_reference: evidence || undefined,
      });
      const updatedContact = { ...contact, sms_consent_status: result.data.sms_consent_status };
      setContact(updatedContact);
      onContactUpdated(updatedContact);
      setSmsConsentDecision("");
      setSmsConsentEvidence("");
      setNotice(result.data.sms_consent_status === "opted_in"
        ? "SMS consent recorded. The assigned staff member can now prepare a message on their own phone."
        : "SMS opt-out recorded. The SMS composer is now blocked for this contact.");
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingSmsConsent(false);
    }
  };

  const createInteraction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canRecordInteraction || savingInteraction) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const rawNextAction = String(form.get("next_action_at") ?? "");
    const nextActionDate = rawNextAction ? new Date(rawNextAction) : null;
    if (nextActionDate && Number.isNaN(nextActionDate.getTime())) {
      setActionError("Enter a valid next-action date and time.");
      return;
    }
    const input: ContactInteractionCreateInput = {
      interaction_type: String(form.get("interaction_type") ?? "call") as ContactInteractionCreateInput["interaction_type"],
      outcome_code: String(form.get("outcome_code") ?? "") || null,
      summary: String(form.get("summary") ?? "").trim() || null,
      next_action_at: nextActionDate ? nextActionDate.toISOString() : null,
    };
    const fingerprint = JSON.stringify({ branchId, contactId: contact.id, ...input });
    if (!interactionRequest.current || interactionRequest.current.fingerprint !== fingerprint) {
      interactionRequest.current = {
        fingerprint,
        id: crypto.randomUUID(),
        occurredAt: input.occurred_at ?? new Date().toISOString(),
      };
    }
    // The occurrence instant is part of the canonical server digest. Pin it to
    // the first submit so a retry with the same key has the exact same payload.
    const stableInput = { ...input, occurred_at: interactionRequest.current.occurredAt };
    setSavingInteraction(true);
    setActionError("");
    setNotice("");
    try {
      const result = await api.createContactInteraction(branchId, contact.id, stableInput, interactionRequest.current.id);
      setInteractions((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)]);
      interactionRequest.current = null;
      setShowInteractionForm(false);
      setNotice(result.idempotent_replay
        ? "This interaction was already recorded. No duplicate was created."
        : "Interaction recorded.");
      formElement.reset();
    } catch (error) {
      if (error instanceof CmiApiError && error.status === 401) onSessionExpired();
      setActionError(actionErrorMessage(error));
    } finally {
      setSavingInteraction(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="cmi-detail-overlay" />
        <Dialog.Content className="cmi-detail-dialog" aria-describedby="cmi-contact-detail-description">
          <header className="cmi-detail-header">
            <div className="cmi-detail-heading">
              <p className="cmi-eyebrow">CONTACT RECORD</p>
              <Dialog.Title className="cmi-detail-title">{displayContactName(contact)}</Dialog.Title>
              <Dialog.Description id="cmi-contact-detail-description">
                Contact details and ordinary follow-up history available within your current access scope.
              </Dialog.Description>
            </div>
            <div className="cmi-detail-header-actions">
              {canUpdateContact && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setEditingContact((value) => !value)} disabled={savingContact}><Pencil size={14} /> {editingContact ? "Cancel edit" : "Edit contact"}</button>}
              {canCreateFollowUp && <button type="button" className="cmi-button cmi-button-primary" onClick={() => onCreateFollowUp(contact)}><Plus size={14} /> Create follow-up</button>}
              <Dialog.Close asChild>
                <button type="button" className="cmi-detail-close" aria-label="Close contact details"><X size={19} /></button>
              </Dialog.Close>
            </div>
          </header>

          <div className="cmi-detail-scroll">
            {loadError && <div className="cmi-detail-alert" role="alert"><AlertCircle size={17} /><span>{loadError}</span></div>}
            {actionError && <div className="cmi-detail-alert" role="alert"><AlertCircle size={17} /><span>{actionError}</span><button type="button" onClick={() => setActionError("")} aria-label="Dismiss error"><X size={15} /></button></div>}
            {notice && <div className="cmi-detail-notice" role="status"><Check size={16} /><span>{notice}</span></div>}

            <section className="cmi-detail-section">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">PROFILE</p><h3>Contact information</h3></div>
                <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}>
                  <RefreshCw size={14} /> Refresh
                </button>
              </div>
              {editingContact && canUpdateContact ? (
                <form className="cmi-detail-form" onSubmit={updateContact}>
                  <div className="cmi-detail-form-grid">
                    <label>First name<input name="first_name" required maxLength={100} defaultValue={contact.first_name} /></label>
                    <label>Last name<input name="last_name" maxLength={100} defaultValue={contact.last_name ?? ""} /></label>
                    <label>Preferred name<input name="preferred_name" maxLength={100} defaultValue={contact.preferred_name ?? ""} /></label>
                    {canUpdatePrivateFields && <label>Age range<select name="age_range" defaultValue={contact.age_range ?? ""}><option value="">Not recorded</option><option value="under_18">Under 18</option><option value="18_24">18–24</option><option value="25_34">25–34</option><option value="35_44">35–44</option><option value="45_54">45–54</option><option value="55_64">55–64</option><option value="65_plus">65+</option><option value="prefer_not_to_say">Prefer not to say</option></select></label>}
                    {canUpdatePrivateFields && <label>Preferred language<input name="preferred_language" maxLength={80} defaultValue={contact.preferred_language ?? ""} /></label>}
                    {canUpdateContactIdentity && <label>Phone number<input name="phone" type="tel" inputMode="tel" placeholder="024 123 4567 or +233 24 123 4567" defaultValue={contact.phone_display ?? contact.phone_e164 ?? ""} /></label>}
                    {canUpdateContactIdentity && <label className="cmi-detail-form-wide">Email address<input name="email" type="email" maxLength={254} defaultValue={contact.email_normalized ?? ""} /></label>}
                  </div>
                  {!canUpdateContactIdentity && <p className="cmi-detail-privacy"><ShieldCheck size={14} />Phone and email cannot be changed with this account's permissions.</p>}
                  <div className="cmi-detail-form-footer">
                    <small>Only ordinary contact details are editable here. Contact status, branch, assignments and history are protected.</small>
                    <div className="cmi-detail-form-actions">
                      <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setEditingContact(false)} disabled={savingContact}>Cancel</button>
                      <button type="submit" className="cmi-button cmi-button-primary" disabled={savingContact || loading}><Save size={14} />{savingContact ? "Saving…" : "Save changes"}</button>
                    </div>
                  </div>
                </form>
              ) : loading ? <p className="cmi-detail-muted" role="status">Loading the latest authorised contact record…</p> : (
                <dl className="cmi-detail-facts">
                  <div><dt>First name</dt><dd>{contact.first_name || "Not recorded"}</dd></div>
                  <div><dt>Last name</dt><dd>{contact.last_name || "Not recorded"}</dd></div>
                  <div><dt>Preferred name</dt><dd>{contact.preferred_name || "Not recorded"}</dd></div>
                  <div><dt>Age range</dt><dd>{contact.age_range?.replaceAll("_", " ") || "Not recorded"}</dd></div>
                  <div><dt>Preferred language</dt><dd>{contact.preferred_language || "Not recorded"}</dd></div>
                  {identityVisible ? <>
                    <div><dt>Phone</dt><dd>{contact.phone_e164 || "Not recorded"}</dd></div>
                    <div><dt>Email</dt><dd>{contact.email_normalized || "Not recorded"}</dd></div>
                  </> : <p className="cmi-detail-privacy"><ShieldCheck size={14} />Phone and email are hidden because this account does not have identity-read permission.</p>}
                </dl>
              )}
            </section>

            <section className="cmi-detail-section cmi-contact-responsibility">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">RESPONSIBILITY</p><h3>Current responsibility</h3></div>
              </div>
              {contact.current_assignment ? (
                <div className="cmi-contact-responsibility-current">
                  <strong>{contact.current_assignment.label}</strong>
                  <span>{contact.current_assignment.assignee_type === "team" ? "Responsible team" : contact.current_assignment.assigned_to_me ? "Assigned to you" : "Responsible staff member"}</span>
                  <small>Since {formatDate(contact.current_assignment.starts_at, timeZone)}</small>
                </div>
              ) : (
                <p className="cmi-detail-muted">{loading ? "Checking the current assignment…" : "No active assignment is recorded for this contact."}</p>
              )}
              {canInitiateNativeContact && nativePhoneNumber && (
                <div className="cmi-contact-communication">
                  <div className="cmi-contact-communication-head">
                    <div>
                      <strong>Reach this contact</strong>
                      <p>Use your own phone and SIM to make the call or prepare a text.</p>
                    </div>
                    <span className="cmi-contact-device-label">YOUR DEVICE</span>
                  </div>
                  <div className="cmi-contact-communication-actions">
                    <a className="cmi-button cmi-button-primary" href={`tel:${nativePhoneNumber}`}>
                      <PhoneCall size={15} /> Call contact
                    </a>
                    {contact.sms_consent_status === "opted_in" ? (
                      <a className="cmi-button cmi-button-secondary" href={nativeSmsComposerHref(nativePhoneNumber, smsMessage)}>
                        <MessageCircle size={15} /> Open messages
                      </a>
                    ) : (
                      <span className="cmi-contact-sms-unavailable">
                        {contact.sms_consent_status === "opted_out"
                          ? "SMS unavailable · visitor opted out"
                          : "SMS unavailable · consent is not recorded"}
                      </span>
                    )}
                  </div>
                  {contact.sms_consent_status === "opted_in" && (
                    <label className="cmi-contact-sms-draft">
                      Message draft
                      <textarea value={smsDraft || defaultSmsMessage} onChange={(event) => setSmsDraft(event.target.value)} rows={3} maxLength={1000} />
                    </label>
                  )}
                  <small className="cmi-contact-communication-note">
                    Calls and texts open in your device apps. PCG Missions does not send SMS, use an SMS API, or claim delivery. After the contact attempt, return here to record the outcome in Contact activity.
                  </small>
                </div>
              )}
            </section>

            {canManageSmsConsent && nativePhoneNumber && (
              <section className="cmi-detail-section cmi-contact-sms-consent">
                <div className="cmi-detail-section-heading">
                  <div><p className="cmi-eyebrow">SMS PERMISSION</p><h3>Consent record</h3></div>
                  <span className={`cmi-contact-consent-status is-${contact.sms_consent_status ?? "unknown"}`}>
                    {contact.sms_consent_status === "opted_in" ? "Opted in" : contact.sms_consent_status === "opted_out" ? "Opted out" : "Not recorded"}
                  </span>
                </div>
                <form className="cmi-detail-form" onSubmit={saveSmsConsent}>
                  <div className="cmi-detail-form-grid">
                    <label>Consent decision
                      <select value={smsConsentDecision} onChange={(event) => {
                        const next = event.target.value as "" | "opted_in" | "opted_out";
                        setSmsConsentDecision(next);
                        if (next === "opted_in" && smsConsentSource === "contact_request") setSmsConsentSource("verbal");
                      }} required>
                        <option value="">Choose a decision</option>
                        <option value="opted_in">Visitor explicitly opted in</option>
                        <option value="opted_out">Visitor opted out</option>
                      </select>
                    </label>
                    <label>Evidence source
                      <select value={smsConsentSource} onChange={(event) => setSmsConsentSource(event.target.value as typeof smsConsentSource)}>
                        <option value="verbal">Verbal</option>
                        <option value="written">Written</option>
                        <option value="digital">Digital</option>
                        <option value="import_verified">Verified import</option>
                        {smsConsentDecision === "opted_out" && <option value="contact_request">Contact request</option>}
                      </select>
                    </label>
                    <label className="cmi-detail-form-wide">Evidence reference
                      <input value={smsConsentEvidence} onChange={(event) => setSmsConsentEvidence(event.target.value)} maxLength={160}
                        placeholder={smsConsentDecision === "opted_in" ? "Required · at least 4 characters" : "Optional reference (max 160 characters)"} />
                    </label>
                  </div>
                  <div className="cmi-detail-form-footer">
                    <small>Only record consent the visitor actually gave. Opt-in requires an evidence reference; opt-out is enforced immediately. The decision is branch-scoped and written to an immutable consent history.</small>
                    <button type="submit" className="cmi-button cmi-button-primary"
                      disabled={!smsConsentDecision || savingSmsConsent || (smsConsentDecision === "opted_in" && smsConsentEvidence.trim().length < 4)}>
                      {savingSmsConsent ? "Saving consent…" : "Save consent decision"}
                    </button>
                  </div>
                </form>
              </section>
            )}

            <section className="cmi-detail-section cmi-contact-assignment-history">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">RESPONSIBILITY HISTORY</p><h3>Assignment changes</h3></div>
                <span className="cmi-detail-count">{assignmentHistory.length}</span>
              </div>
              <div className="cmi-detail-timeline">
                {assignmentHistory.map((entry) => {
                  const target = entry.assignee_type === "team"
                    ? entry.team_name || "Assigned team"
                    : entry.assignee_name || "Assigned staff member";
                  return <article className="cmi-detail-timeline-item" key={entry.id}>
                    <div className="cmi-detail-timeline-icon"><Users size={15} /></div>
                    <div>
                      <strong>{entry.action === "deleted" ? "Permanently deleted assignment for " : entry.action === "assigned" ? "Assigned to " : entry.action === "ended_early" ? "Handoff ended early for " : "Assignment ended for "}{target}</strong>
                      <small>{entry.action === "deleted" ? "Deleted by " : entry.action === "assigned" ? "Recorded by " : "Ended by "}{entry.actor_name || "Staff member"} · {formatDate(entry.created_at, timeZone)}</small>
                      <p>{entry.reason}</p>
                      {canAssignContact && entry.action === "assigned" && entry.assignment_is_active === 1 && (
                        <div className="cmi-assignment-delete-action">
                          {deletingAssignmentId === entry.assignment_id ? (
                            <form className="cmi-detail-form" onSubmit={(event) => void deleteAssignment(event, entry.assignment_id)}>
                              <label htmlFor={`cmi-delete-assignment-reason-${entry.assignment_id}`}>Reason for permanent deletion</label>
                              <textarea
                                id={`cmi-delete-assignment-reason-${entry.assignment_id}`}
                                value={assignmentDeletionReason}
                                onChange={(event) => setAssignmentDeletionReason(event.target.value)}
                                minLength={10}
                                maxLength={500}
                                rows={2}
                                required
                                placeholder="Explain why this assignment must be permanently removed (10–500 characters)."
                              />
                              <div className="cmi-detail-form-footer">
                                <small>This permanently removes the assignment and unassigns linked tasks. Contact reports, task records and event history remain.</small>
                                <button type="button" className="cmi-button cmi-button-secondary" onClick={() => { setDeletingAssignmentId(null); setAssignmentDeletionReason(""); }} disabled={savingAssignmentDeletion}>Cancel</button>
                                <button type="submit" className="cmi-button cmi-button-secondary" disabled={assignmentDeletionReason.trim().length < 10 || savingAssignmentDeletion}>
                                  {savingAssignmentDeletion ? "Deleting…" : "Confirm permanent deletion"}
                                </button>
                              </div>
                            </form>
                          ) : (
                            <button
                              type="button"
                              className="cmi-button cmi-button-secondary"
                              onClick={() => { setDeletingAssignmentId(entry.assignment_id); setAssignmentDeletionReason(""); }}
                              disabled={savingAssignmentDeletion}
                            >
                              Delete assignment
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </article>;
                })}
                {!loading && assignmentHistory.length === 0 && <p className="cmi-detail-muted">No assignment changes have been recorded for this contact.</p>}
              </div>
            </section>

            {canAssignContact && <section className="cmi-detail-section">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">RESPONSIBILITY</p><h3>Assign contact</h3></div>
              </div>
              <form className="cmi-detail-form" onSubmit={assignContact}>
                <label htmlFor="cmi-contact-assignee">Assign to staff member or team</label>
                <select id="cmi-contact-assignee" value={assignmentTarget} onChange={(event) => setAssignmentTarget(event.target.value)} required>
                  <option value="">Choose an active staff member or team</option>
                  {staffMembers.some((member) => isEligibleContactAssignee(member)) && <optgroup label="Staff">
                    {staffMembers.filter((member) => isEligibleContactAssignee(member)).map((member) =>
                      <option key={member.id} value={`staff:${member.id}`}>{member.full_name} · {member.roles.map((role) => role.name).join(", ")}</option>
                    )}
                  </optgroup>}
                  {teams.some((team) => teamHasEligibleContactLeader(team)) && <optgroup label="Teams">
                    {teams.filter((team) => teamHasEligibleContactLeader(team)).map((team) =>
                      <option key={team.id} value={`team:${team.id}`}>{team.name}</option>
                    )}
                  </optgroup>}
                </select>
                <label htmlFor="cmi-contact-assignment-reason">Reason for assignment</label>
                <textarea id="cmi-contact-assignment-reason" value={assignmentReason} onChange={(event) => setAssignmentReason(event.target.value)} minLength={10} maxLength={500} rows={2} required placeholder="Record why this staff member is taking responsibility (10–500 characters)." />
                <div className="cmi-detail-form-footer">
                  <small>Only staff with an active role in this branch can be assigned. The server rechecks branch access and records the change in the assignment history.</small>
                  <button type="submit" className="cmi-button cmi-button-primary" disabled={!assignmentTarget || assignmentReason.trim().length < 10 || savingAssignment || (!staffMembers.some((member) => isEligibleContactAssignee(member)) && !teams.some((team) => teamHasEligibleContactLeader(team)))}>
                    {savingAssignment ? "Assigning…" : "Assign contact"}
                  </button>
                </div>
              </form>
            </section>}

            <section className="cmi-detail-section">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">CONTACT HISTORY</p><h3>Notes</h3></div>
                {canReadNotes && <span className="cmi-detail-count">{notes.length}</span>}
              </div>
              {canCreateNotes && <form className="cmi-detail-form" onSubmit={createNote}>
                <label htmlFor="cmi-contact-note">Add an ordinary follow-up note</label>
                <textarea id="cmi-contact-note" value={noteBody} onChange={(event) => setNoteBody(event.target.value)} maxLength={4000} rows={3} placeholder="Record a practical follow-up detail…" />
                <div className="cmi-detail-form-footer">
                  <small>Do not include prayer requests, pastoral care details, credentials or other sensitive information.</small>
                  <button type="submit" className="cmi-button cmi-button-primary" disabled={!noteBody.trim() || savingNote}>
                    <Plus size={14} />{savingNote ? "Saving…" : "Save note"}
                  </button>
                </div>
              </form>}
              {canReadNotes ? (
                <div className="cmi-detail-timeline">
                  {notes.map((note) => <article className="cmi-detail-timeline-item" key={note.id}>
                    <div className="cmi-detail-timeline-icon"><MessageSquareText size={15} /></div>
                    <div><p>{note.body}</p><small>Recorded by {note.author_name || "Staff member"}</small><time dateTime={note.created_at}>{formatDate(note.created_at, timeZone)}</time></div>
                  </article>)}
                  {!loading && notes.length === 0 && <p className="cmi-detail-muted">No ordinary follow-up notes have been recorded yet.</p>}
                </div>
              ) : (
                <p className="cmi-detail-muted">Note history is not included in this account's permissions.</p>
              )}
            </section>

            <section className="cmi-detail-section">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">RECENT ACTIVITY</p><h3>Calls and visits</h3></div>
                {canRecordInteraction && <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowInteractionForm((value) => !value)}>
                  <Plus size={14} /> Record interaction
                </button>}
              </div>
              {showInteractionForm && canRecordInteraction && <form className="cmi-detail-form" onSubmit={createInteraction}>
                <div className="cmi-detail-form-grid">
                  <label>Type<select name="interaction_type" defaultValue="call"><option value="call">Call</option><option value="visit">Visit</option><option value="message">Message</option><option value="meeting">Meeting</option><option value="other">Other</option></select></label>
                  <label>Outcome<select name="outcome_code" defaultValue=""><option value="">Not specified</option><option value="answered">Answered</option><option value="no_answer">No answer</option><option value="follow_up_required">Follow-up required</option><option value="visit_completed">Visit completed</option><option value="not_interested">Not interested</option></select></label>
                  <label className="cmi-detail-form-wide">Next action date <span>Optional</span><input type="datetime-local" name="next_action_at" aria-label={`Next action due in ${timeZone}`} />
                      <small>Times are interpreted in the branch timezone: {timeZone}.</small></label>
                  <label className="cmi-detail-form-wide">Summary <span>Ordinary operational details only</span><textarea name="summary" rows={3} maxLength={1000} placeholder="What happened and what is the next practical step?" /></label>
                </div>
                <div className="cmi-detail-form-footer">
                  <small>Interaction records are visible only with the contact's authorised history.</small>
                  <div className="cmi-detail-form-actions">
                    <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowInteractionForm(false)}>Cancel</button>
                    <button type="submit" className="cmi-button cmi-button-primary" disabled={savingInteraction}>{savingInteraction ? "Saving…" : "Record activity"}</button>
                  </div>
                </div>
              </form>}
              <div className="cmi-detail-timeline">
                {interactions.map((interaction) => <article className="cmi-detail-timeline-item" key={interaction.id}>
                  <div className="cmi-detail-timeline-icon"><Phone size={15} /></div>
                  <div>
                    <div className="cmi-detail-entry-heading">
                      <strong>{interactionLabel(interaction.interaction_type)}</strong>
                      {interaction.outcome_code && <span className="cmi-detail-outcome">{outcomeLabel(interaction.outcome_code)}</span>}
                    </div>
                    {interaction.summary && <p>{interaction.summary}</p>}
                    <small className="cmi-detail-entry-author">Recorded by {interaction.actor_name || "Staff member"}</small>
                    <time dateTime={interaction.occurred_at}>{formatDate(interaction.occurred_at, timeZone)}</time>
                    {interaction.next_action_at && <small className="cmi-detail-next-action"><CalendarClock size={13} /> Next action {formatDate(interaction.next_action_at, timeZone)}</small>}
                  </div>
                </article>)}
                {!loading && interactions.length === 0 && <p className="cmi-detail-muted">No calls, visits or other interactions have been recorded yet.</p>}
              </div>
            </section>

            <section className="cmi-detail-section cmi-followup-reports">
              <div className="cmi-detail-section-heading">
                <div><p className="cmi-eyebrow">ASSIGNED CONTACT REPORTS</p><h3>Follow-up reports</h3></div>
                <div className="cmi-detail-header-actions">
                  <span className="cmi-detail-count">{followUpReports.length}</span>
                  {canRecordInteraction && contact.can_write_followup_report && (
                    <button type="button" className="cmi-button cmi-button-primary"
                      onClick={() => setShowFollowUpReportForm((value) => !value)}
                      disabled={savingFollowUpReport}>
                      <Plus size={14} /> Write report
                    </button>
                  )}
                </div>
              </div>
              {showFollowUpReportForm && canRecordInteraction && contact.can_write_followup_report && (
                <form className="cmi-detail-form" onSubmit={createFollowUpReport}>
                  <div className="cmi-detail-form-grid">
                    <label>Contact method
                      <select name="interaction_type" defaultValue="call" required>
                        <option value="call">Phone call</option><option value="visit">In-person visit</option>
                        <option value="message">Message</option><option value="meeting">Meeting</option><option value="other">Other</option>
                      </select>
                    </label>
                    <label>Outcome
                      <select name="outcome_code" defaultValue="connected" required>
                        <option value="connected">Contact made</option><option value="no_answer">No response</option>
                        <option value="follow_up_required">Further follow-up needed</option>
                        <option value="visit_completed">Visit completed</option>
                        <option value="not_interested">Not interested</option><option value="other">Other</option>
                      </select>
                    </label>
                    <label className="cmi-detail-form-wide">Follow-up report <span>Required · 20–4,000 characters</span>
                      <textarea name="report_body" rows={5} minLength={20} maxLength={4000} required
                        placeholder={"Attempt: What contact action was made?\nResponse: What did the visitor communicate?\nOutcome: What was completed or agreed?"} />
                      <small>Standard report format: attempt → response → outcome. Keep it factual, concise and operational; do not include restricted prayer or pastoral-care details.</small>
                    </label>
                    <label className="cmi-detail-form-wide">Next action <span>Required for no response or further follow-up</span>
                      <input name="next_action" maxLength={500} placeholder="What should happen next?" />
                    </label>
                    <label className="cmi-detail-form-wide">Next action due <span>Enter together with the next action</span>
                      <input type="datetime-local" name="next_action_at" />
                    </label>
                  </div>
                  <div className="cmi-detail-form-footer">
                    <small>Reports are permanent ministry records. When you enter both a next action and due time, PCG Missions creates an assigned task automatically. No response and further follow-up outcomes require a next action. Use ordinary operational details only—never include prayer requests, pastoral-care narratives, credentials or other sensitive information.</small>
                    <div className="cmi-detail-form-actions">
                      <button type="button" className="cmi-button cmi-button-secondary" onClick={() => setShowFollowUpReportForm(false)} disabled={savingFollowUpReport}>Cancel</button>
                      <button type="submit" className="cmi-button cmi-button-primary" disabled={savingFollowUpReport || !contact.can_write_followup_report}>
                        <FileText size={14} />{savingFollowUpReport ? "Submitting…" : "Submit report"}
                      </button>
                    </div>
                  </div>
                </form>
              )}
              <div className="cmi-detail-timeline">
                {followUpReports.map((report) => (
                  <article className="cmi-detail-timeline-item cmi-followup-report-item" key={report.id}>
                    <div className="cmi-detail-timeline-icon"><FileText size={15} /></div>
                    <div>
                      <div className="cmi-detail-entry-heading">
                        <span className="cmi-detail-outcome">{outcomeLabel(report.outcome_code)}</span>
                        <small className="cmi-detail-entry-author">Submitted by {report.author_name || "Staff member"}</small>
                      </div>
                      <p className="cmi-detail-report-body">{report.report_body}</p>
                      <time dateTime={report.created_at}>{formatDate(report.created_at, timeZone)}</time>
                      {report.next_action && <small className="cmi-detail-next-action">Next: {report.next_action}</small>}
                      {report.next_action_at && <small className="cmi-detail-next-action"><CalendarClock size={13} /> Due {formatDate(report.next_action_at, timeZone)}</small>}
                      {report.followup_task_id
                        ? <small className="cmi-detail-next-action"><Check size={13} /> Scheduled as a follow-up task</small>
                        : report.next_action && <small className="cmi-detail-next-action">Legacy next action · no task was scheduled</small>}
                    </div>
                  </article>
                ))}
                {!loading && followUpReports.length === 0 && (
                  <p className="cmi-detail-muted">No follow-up reports have been submitted for this contact.</p>
                )}
              </div>
            </section>
            </div>
          <footer className="cmi-detail-footer"><span><Clock3 size={14} /> Times shown in {timeZone}</span><Dialog.Close asChild><button type="button" className="cmi-button cmi-button-secondary">Close record</button></Dialog.Close></footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
