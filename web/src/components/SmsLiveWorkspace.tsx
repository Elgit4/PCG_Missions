import { MessageSquareText, ShieldCheck } from "lucide-react";
import type { CmiApiClient } from "../lib/cmi-api";

interface Props {
  branchId: string;
  api: CmiApiClient;
  onSessionExpired: () => void;
  canSend: boolean;
  canManageConsent: boolean;
}

export function SmsLiveWorkspace(props: Props) {
  const scope = props.branchId ? "this branch" : "the current workspace";

  return (
    <section className="cmi-panel cmi-sms-unavailable" role="status" aria-labelledby="cmi-sms-unavailable-title">
      <div className="cmi-sms-unavailable-heading">
        <span className="cmi-sms-unavailable-icon" aria-hidden="true"><MessageSquareText size={22} /></span>
        <div>
          <p className="cmi-eyebrow">COMMUNICATIONS</p>
          <h3 id="cmi-sms-unavailable-title">SMS</h3>
          <p>Central SMS sending is disabled for {scope}.</p>
        </div>
        <span className="cmi-sms-unavailable-status"><ShieldCheck size={14} />Device messaging only</span>
      </div>
      <p className="cmi-sms-unavailable-detail">
        PCG Missions does not send SMS from this workspace. For an assigned contact,
        open the contact record and use Open messages when the visitor has explicitly
        opted in and your account has permission to view the phone number. This opens
        your own device's messaging app and uses your SIM; PCG does not dispatch the
        message or report delivery.
      </p>
    </section>
  );
}
