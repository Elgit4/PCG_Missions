# Arkesel sandbox test setup

This feature provides a single-message **sandbox-only** test path in the non-production Cloudflare Worker.

## What it does

- Provides a staff-authorised, read-only API-key check via Arkesel API v2 `GET https://sms.arkesel.com/api/v2/clients/balance-details`; the Worker returns only connection status and never exposes account balances.
- Uses Arkesel API v2 `POST https://sms.arkesel.com/api/v2/sms/send` for the separate sandbox message test.
- Forces `sandbox: true` on the server. The browser cannot change the sender, sandbox flag, callback URL or recipients.
- Accepts one Ghanaian E.164 recipient (`+233XXXXXXXXX`) and one message of 1–320 characters.
- Uses the fixed sandbox sender ID `PCGMissions` (11 characters).
- Allows only Admin/Pastor and Coordinator via the `sms.sandbox.test` capability.
- Limits each staff profile to five submissions per 15-minute window.
- Stores immutable send-audit events with masked recipient, message character count, provider status and provider message ID. No message body or full number is persisted.
- Requests signed delivery callbacks at `/api/v1/webhooks/arkesel/sms-delivery`. The public callback requires no staff login, but verifies Arkesel's HMAC signature and a five-minute timestamp window.
- Displays callback status only to staff with the same branch-scoped sandbox capability.
- Does not create campaigns, bulk sends, automated sends, reminders, visitor-contact messages or live-send routes.

Arkesel documents that sandbox submissions are not billed or forwarded to mobile networks. Sandbox callback statuses are simulated too; they are not proof of handset delivery.

## Configure preview only

1. Use an existing Arkesel API key that Arkesel accepts. The Worker trims accidental leading/trailing whitespace before sending the `api-key` header and forces `sandbox: true`; do not rotate the Main API key just to enable preview testing.
2. Retrieve the existing webhook signing secret with `GET /api/v2/webhooks/secret` in a secure environment. Retrieving does not create or rotate it. If no secret exists, sandbox sends can still be tested, but the Worker omits `callback_url` and delivery-status callbacks remain unavailable until a separately approved secret-rotation plan is agreed. Never paste either credential into ChatGPT, source control, GitHub issues or command-line arguments.
3. From the `cloudflare` directory, set the API key as a **preview Worker secret**:

   ```powershell
   npx wrangler secret put ARKESEL_API_KEY --env preview
   ```

4. Set the webhook signing secret separately as a **preview Worker secret**:

   ```powershell
   npx wrangler secret put ARKESEL_WEBHOOK_SECRET --env preview
   ```

5. Paste each credential only into its secure Wrangler prompt. Do not configure either as a Pages/Vite variable or a production secret.
6. Use **Check Arkesel API key** in the preview SMS sandbox workspace first. This performs a GET request only and never sends an SMS or rotates credentials. Arkesel's account-details endpoint may include balance data in its response; the Worker discards that payload and returns only connection status, so no balance is displayed or persisted. If the check succeeds, the stored key was accepted by Arkesel. If it returns 401, Arkesel rejected the stored key. A successful key check does not prove that the sender ID is approved.
7. Apply migrations through the controlled preview D1 procedure. Deploy to preview only after review and explicit release approval. Verify sandbox acceptance, signature rejection, stale timestamp rejection, replay handling and role denial.

The Worker requires only the preview API key to perform the read-only connection check and submit a sandbox test. If a valid-length webhook secret is configured, it also registers the signed callback URL; otherwise it omits the callback URL and still permits the sandbox submission. Callback requests fail closed until the webhook signing secret is configured. This guide does not authorize production setup or deployment.

## Callback contract

- The Worker sends a server-generated HTTPS `callback_url` with the forced sandbox request.
- Arkesel calls the callback with query parameters `sms_id` and `status`.
- Required headers: `X-Arkesel-Webhook-Timestamp`, `X-Arkesel-Webhook-Signature` and `X-Arkesel-Webhook-Id`.
- Signature: HMAC-SHA256 over `{timestamp}.{compact JSON with alphabetically sorted keys}`; each `v1=` signature is checked with a constant-time comparison.
- Reject timestamps more than five minutes from the Worker clock.
- Callback payload fingerprints prevent a replay with a changed callback-ID header. Callback IDs reused with a different payload are rejected.
- Unknown message IDs are acknowledged and ignored. Only IDs first recorded as accepted by this sandbox Worker can be matched.
- Callback rows are immutable and retain callback ID, payload fingerprint, branch/staff attribution, provider message ID, status and timestamps only.

Arkesel may batch callback notifications. Use Refresh status in the sandbox workspace to retrieve the latest persisted state.

## Live messaging remains disabled by default

A separate consent-gated production live-send path is now implemented behind the explicit production Worker flag `SMS_LIVE_ENABLED=false`. The sandbox endpoints above remain unavailable in production; live dispatch uses separate capabilities, consent evidence, rate limits, append-only audit and signed callbacks. No live send can occur while the feature flag is false.

See [ARKESEL_PRODUCTION_SMS.md](./ARKESEL_PRODUCTION_SMS.md) for the production implementation, owner/provider activation gates and remaining limitations. Scheduled visitor messaging, inbound STOP/HELP processing, campaigns, bulk sends and monetary spend caps are not enabled.
