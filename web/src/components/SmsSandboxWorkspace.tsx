import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Info, MessageSquareText, RefreshCw, ShieldCheck } from "lucide-react";
import { CmiApiClient, CmiApiError, type SmsSandboxConnectionResult, type SmsSandboxDeliveryRecord, type SmsSandboxTestResult } from "../lib/cmi-api";
import { formatApplicationError } from "../lib/error-messages";

interface SmsSandboxWorkspaceProps {
  branchId: string;
  api: CmiApiClient;
  onSessionExpired: () => void;
}

export function SmsSandboxWorkspace({
  branchId,
  api,
  onSessionExpired,
}: SmsSandboxWorkspaceProps) {
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("PCG Missions sandbox test. No SMS will be delivered to this phone.");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SmsSandboxTestResult | null>(null);
  const [deliveries, setDeliveries] = useState<SmsSandboxDeliveryRecord[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [deliveryError, setDeliveryError] = useState("");
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [connectionResult, setConnectionResult] = useState<SmsSandboxConnectionResult | null>(null);

  const checkConnection = async () => {
    if (checkingConnection || !branchId) return;
    setCheckingConnection(true);
    setConnectionError("");
    setConnectionResult(null);
    try {
      const response = await api.checkSmsSandboxConnection(branchId);
      setConnectionResult(response.data);
    } catch (requestError) {
      if (requestError instanceof CmiApiError && requestError.status === 401) {
        onSessionExpired();
        return;
      }
      setConnectionError(formatApplicationError(requestError, "The Arkesel connection check failed. No SMS was sent."));
    } finally {
      setCheckingConnection(false);
    }
  };

  const refreshDeliveries = useCallback(async () => {
    if (!branchId) return;
    setLoadingDeliveries(true);
    setDeliveryError("");
    try {
      const response = await api.listSmsSandboxDeliveries(branchId, 10);
      setDeliveries(response.data);
    } catch (requestError) {
      if (requestError instanceof CmiApiError && requestError.status === 401) {
        onSessionExpired();
        return;
      }
      setDeliveryError("Delivery callback history is temporarily unavailable.");
    } finally {
      setLoadingDeliveries(false);
    }
  }, [api, branchId, onSessionExpired]);

  useEffect(() => {
    void refreshDeliveries();
  }, [refreshDeliveries]);

  const submitTest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending || !branchId) return;
    const normalizedRecipient = recipient.trim();
    const normalizedMessage = message.trim();
    if (!/^\+233\d{9}$/.test(normalizedRecipient)) {
      setError("Enter a Ghanaian mobile number in +233 format, for example +233241234567.");
      return;
    }
    if (!normalizedMessage || Array.from(normalizedMessage).length > 320) {
      setError("Enter a message of 1–320 characters.");
      return;
    }

    setSending(true);
    setError("");
    setResult(null);
    try {
      const response = await api.sendSmsSandboxTest(branchId, {
        recipient: normalizedRecipient,
        message: normalizedMessage,
      });
      setResult(response.data);
      void refreshDeliveries();
    } catch (requestError) {
      if (requestError instanceof CmiApiError && requestError.status === 401) {
        onSessionExpired();
        return;
      }
      setError(formatApplicationError(requestError, "The sandbox test could not be submitted. Check the preview configuration and try again."));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="cmi-panel cmi-sms-sandbox">
      <div className="cmi-panel-heading">
        <div>
          <p className="cmi-eyebrow">COMMUNICATIONS · PREVIEW ONLY</p>
          <h3>Arkesel SMS sandbox</h3>
          <p>Submit one controlled test request to verify the Arkesel API connection. This is not a visitor messaging tool.</p>
        </div>
        <span className="cmi-sms-sandbox-badge"><ShieldCheck size={14} /> Sandbox enforced</span>
      </div>

      <div className="cmi-sms-sandbox-notice" role="note">
        <Info size={18} />
        <div>
          <strong>No message reaches a mobile phone</strong>
          <p>The Worker always sends <code>sandbox: true</code>. Arkesel's sandbox simulates API acceptance without delivering the message to mobile networks. Use a test number you control, not a visitor's contact details.</p>
        </div>
      </div>

      <div className="cmi-sms-sandbox-connection-check">
        <button
          type="button"
          className="cmi-button cmi-button-secondary"
          onClick={() => void checkConnection()}
          disabled={checkingConnection}
        >
          <ShieldCheck size={15} /> {checkingConnection ? "Checking API key…" : "Check Arkesel API key"}
        </button>
        <small>Read-only API-key check. It sends no SMS; Arkesel returns account details, but balances are not displayed or stored.</small>
      </div>

      {connectionError && <div className="cmi-sms-sandbox-feedback is-error" role="alert">{connectionError}</div>}
      {connectionResult && (
        <div className="cmi-sms-sandbox-feedback is-success" role="status">
          <CheckCircle2 size={18} />
          <div>
            <strong>Arkesel API key accepted</strong>
            <p>{connectionResult.message}</p>
            <small>Checked {new Date(connectionResult.checked_at).toLocaleString("en-GH", { timeZone: "Africa/Accra" })}</small>
          </div>
        </div>
      )}

      {error && <div className="cmi-sms-sandbox-feedback is-error" role="alert">{error}</div>}
      {result && (
        <div className="cmi-sms-sandbox-feedback is-success" role="status">
          <CheckCircle2 size={18} />
          <div>
            <strong>Arkesel accepted the sandbox request</strong>
            <p>{result.message}</p>
            {result.provider_message_id && <small>Sandbox reference: <code>{result.provider_message_id}</code></small>}
          </div>
        </div>
      )}

      <form className="cmi-sms-sandbox-form" onSubmit={(event) => void submitTest(event)}>
        <label htmlFor="cmi-sms-sandbox-recipient">
          Test recipient
          <span>Ghanaian number in international format</span>
        </label>
        <input
          id="cmi-sms-sandbox-recipient"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={13}
          placeholder="+233241234567"
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
          required
        />
        <label htmlFor="cmi-sms-sandbox-message">
          Test message
          <span>Maximum 320 characters · {Array.from(message).length}/320</span>
        </label>
        <textarea
          id="cmi-sms-sandbox-message"
          rows={4}
          maxLength={320}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          required
        />
        <div className="cmi-sms-sandbox-footer">
          <small>Up to five sandbox submissions per staff account every 15 minutes. Message content and full phone numbers are not stored in the audit log.</small>
          <button type="submit" className="cmi-button cmi-button-primary" disabled={sending || !recipient.trim() || !message.trim()}>
            <MessageSquareText size={15} /> {sending ? "Submitting sandbox test…" : "Run sandbox test"}
          </button>
        </div>
      </form>

      <section className="cmi-sms-sandbox-history" aria-label="Recent sandbox delivery callbacks">
        <div className="cmi-sms-sandbox-history-heading">
          <div>
            <strong>Recent sandbox activity</strong>
            <p>Arkesel callback statuses are simulated in sandbox mode. They do not confirm delivery to a handset.</p>
          </div>
          <button
            type="button"
            className="cmi-button cmi-button-secondary"
            onClick={() => void refreshDeliveries()}
            disabled={loadingDeliveries}
          >
            <RefreshCw size={14} />
            {loadingDeliveries ? "Refreshing…" : "Refresh status"}
          </button>
        </div>
        {deliveryError && <p className="cmi-sms-sandbox-history-error" role="alert">{deliveryError}</p>}
        {deliveries.length === 0 ? (
          <p className="cmi-sms-sandbox-history-empty">
            {loadingDeliveries ? "Loading recent tests…" : "No accepted sandbox tests have callback history yet."}
          </p>
        ) : (
          <div className="cmi-sms-sandbox-history-list">
            {deliveries.map((delivery) => (
              <article className="cmi-sms-sandbox-history-item" key={delivery.provider_message_id}>
                <div>
                  <strong>{delivery.delivery_status ? `Sandbox callback · ${delivery.delivery_status}` : "Awaiting sandbox callback"}</strong>
                  <small>{delivery.recipient_masked} · {new Date(delivery.submitted_at).toLocaleString("en-GH", { timeZone: "Africa/Accra" })}</small>
                </div>
                <code>{delivery.provider_message_id}</code>
              </article>
            ))}
          </div>
        )}
      </section>

      <p className="cmi-sms-sandbox-unavailable">
        Live SMS, bulk messaging, scheduled messaging, contact-based sends and delivery automation remain disabled.
      </p>
    </div>
  );
}
