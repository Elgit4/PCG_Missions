import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, ShieldCheck, Users } from "lucide-react";
import { CmiApiClient, CmiApiError, type TeamPlacementOption } from "../lib/cmi-api";
import { formatApplicationError } from "../lib/error-messages";

interface TeamPlacementOnboardingProps {
  api: CmiApiClient;
  branchId: string;
  staffName: string;
  onComplete: () => void;
}

export function TeamPlacementOnboarding({
  api,
  branchId,
  staffName,
  onComplete,
}: TeamPlacementOnboardingProps) {
  const [teams, setTeams] = useState<TeamPlacementOption[]>([]);
  const [previousRequestRejected, setPreviousRequestRejected] = useState(false);
  const [previousReviewNote, setPreviousReviewNote] = useState("");
  const [selection, setSelection] = useState("");
  const [proposedName, setProposedName] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api.getTeamPlacementState(branchId).then((result) => {
      if (!active) return;
      setTeams(result.data.teams);
      setPreviousRequestRejected(result.data.status === "rejected");
      setPreviousReviewNote(result.data.request?.review_note ?? "");
      if (result.data.status !== "required" && result.data.status !== "rejected") {
        onComplete();
      }
    }).catch((cause) => {
      if (!active) return;
      if (cause instanceof CmiApiError && cause.status === 401) {
        setError("Your session has expired. Sign in again to continue.");
      } else {
        setError(formatApplicationError(cause, "We could not load the available ministry teams."));
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [api, branchId, onComplete]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !selection) return;
    if (selection === "other" && proposedName.trim().length < 2) {
      setError("Enter the name of the team you are requesting.");
      return;
    }
    if (reason.trim().length < 10) {
      setError("Add a short note so the team manager understands your placement request.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api.submitTeamPlacementRequest(branchId, {
        ...(selection === "other" ? { requested_team_name: proposedName.trim() } : { team_id: selection }),
        reason: reason.trim(),
      });
      setSubmitted(true);
    } catch (cause) {
      if (cause instanceof CmiApiError && cause.status === 401) {
        setError("Your session has expired. Sign in again to continue.");
      } else if (cause instanceof CmiApiError && cause.code === "TEAM_PLACEMENT_ALREADY_SUBMITTED") {
        onComplete();
      } else {
        setError(formatApplicationError(cause, "We could not submit your team placement request."));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="team-placement-page">
      <section className="team-placement-card" aria-labelledby="team-placement-title">
        <div className="team-placement-brand">
          <span className="team-placement-brand-mark"><img src="/logo.svg" alt="" /></span>
          <span><strong>PCG MISSIONS</strong><small>STAFF WORKSPACE</small></span>
        </div>
        {submitted ? (
          <div className="team-placement-success">
            <span className="team-placement-success-icon"><CheckCircle2 size={25} /></span>
            <p className="staff-login-overline">REQUEST SUBMITTED</p>
            <h1 id="team-placement-title">Your team request is with a manager.</h1>
            <p>Your account is active. A Team Manager or authorised administrator will review your request before any team membership is created.</p>
            <button type="button" className="cmi-button cmi-button-primary" onClick={onComplete}>
              Continue to workspace <ArrowRight size={16} />
            </button>
          </div>
        ) : (
          <>
            <div className="team-placement-intro-icon"><Users size={20} /></div>
            <p className="staff-login-overline">FIRST-LOGIN SETUP</p>
            <h1 id="team-placement-title">Welcome, {staffName.split(" ")[0]}.</h1>
            <p className="team-placement-description">Choose the ministry team you will serve with. This is a placement request, not an access or role change. A manager must approve it before membership becomes active.</p>
            {previousRequestRejected && (
              <div className="team-placement-description" role="note">
                <strong>Feedback on your previous request</strong>
                <p>{previousReviewNote || "Your previous request was declined. Review your selection and submit an updated request."}</p>
              </div>
            )}
            {loading ? <p className="team-placement-loading">Loading available teams…</p> : (
              <form onSubmit={(event) => void submit(event)}>
                <label className="team-placement-label" htmlFor="team-placement-choice">Ministry team</label>
                <select id="team-placement-choice" value={selection} onChange={(event) => setSelection(event.target.value)} required>
                  <option value="" disabled>Select a team</option>
                  {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                  <option value="other">Other — request a new team</option>
                </select>
                {selection === "other" && (
                  <>
                    <label className="team-placement-label" htmlFor="team-placement-name">Requested team name</label>
                    <input id="team-placement-name" value={proposedName} onChange={(event) => setProposedName(event.target.value)} maxLength={160} minLength={2} placeholder="Enter the ministry team name" required />
                  </>
                )}
                <label className="team-placement-label" htmlFor="team-placement-reason">A note for the team manager</label>
                <textarea id="team-placement-reason" value={reason} onChange={(event) => setReason(event.target.value)} minLength={10} maxLength={500} rows={3} placeholder="Briefly explain the ministry area you are joining or requesting." required />
                <div className="team-placement-security-note"><ShieldCheck size={16} /><span>Team placement does not grant additional permissions. Your system role and branch access remain unchanged.</span></div>
                <button type="submit" className="cmi-button cmi-button-primary" disabled={saving || loading || !selection}>
                  {saving ? "Submitting request…" : "Submit placement request"} <ArrowRight size={16} />
                </button>
              </form>
            )}
          </>
        )}
        {error && !submitted && <p className="team-placement-error" role="alert">{error}</p>}
      </section>
    </main>
  );
}
