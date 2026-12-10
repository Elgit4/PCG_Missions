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
          <p>SMS messaging is not available now for {scope}.</p>
        </div>
        <span className="cmi-sms-unavailable-status"><ShieldCheck size={14} />Not available now</span>
      </div>
      <p className="cmi-sms-unavailable-detail">
        Live SMS is disabled. No message can be sent from this staff workspace.
        The service will remain unavailable until provider configuration, sender approval
        and end-to-end delivery checks have been completed.
      </p>
    </section>
  );
}
