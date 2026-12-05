# PCG Missions — Arkesel production SMS

## Implemented production controls

The live Worker path is separate from the preview-only sandbox. It supports one contact and one message per request; it does not expose a campaign or bulk-send endpoint.

- Existing contacts default to `sms_consent_status = 'unknown'`. Only an explicit `opted_in` state can pass the send handler. A phone-level latest-decision check carries opt-outs across duplicate contact records and branches using the shared sender ID. The immutable consent audit retains the phone number snapshot for each decision so changing a contact's current number cannot silently transfer consent to a new number; snapshots are not returned by the UI or delivery-history API.
- Consent changes require `sms.consent.manage`, are branch-scoped and append immutable evidence events. Opt-out is immediately enforced by the send query.
- Live sends require `sms.live.send`, an active contact in the selected branch, a Ghanaian E.164 number, a valid message, an idempotency key and the production feature flag.
- The provider key, callback secret and sender ID are server-side Worker secrets. The sender ID is limited to 11 characters and its approval status is checked through Arkesel before every live send.
- Every request is audited before the provider call. Message bodies and full recipient numbers are not stored in the SMS audit.
- The initial guardrails are 10 attempts per staff member per 15 minutes and 50 attempts per branch per UTC day. There are no automatic retries. A timeout is reported as an unknown outcome; check the Arkesel dashboard before trying again.
- Delivery callbacks use the same HMAC-SHA256, five-minute timestamp and callback-ID replay checks as the sandbox path. Live callbacks are persisted separately and shown in branch-scoped history.
- The production feature flag is explicitly `false` in Wrangler. The live route is not available in preview.

## Required owner/provider actions before activation

These steps are intentionally not automated. They can affect the Arkesel account or cause real messages to be billed.

1. In Arkesel, verify that the Main SMS API key is active and that the PCG Missions sender ID is approved for Ghana. The API key being accepted is not proof that the sender ID is approved.
2. Retrieve the existing Arkesel webhook signing secret. If none exists, agree on a rotation window first; rotating it can invalidate callbacks until the production secret is updated.
3. Add the live credentials to the production Worker only, using secure Wrangler prompts from the `cloudflare` directory:

   ```powershell
   npx wrangler secret put ARKESEL_API_KEY --env production
   npx wrangler secret put ARKESEL_WEBHOOK_SECRET --env production
   npx wrangler secret put ARKESEL_SENDER_ID --env production
   ```

   Never paste credentials into chat, GitHub, source files, Pages variables or shell command arguments. Do not copy the preview secret into production by assumption.
4. Apply migration 0054 only through the guarded production release workflow. Existing contacts remain `unknown`; do not bulk-mark them as opted in. Capture and audit consent through the SMS workspace only when evidence exists.
5. Verify the production readiness endpoint and signed callback path with synthetic provider data or a provider-approved non-delivery method. Do not use a visitor's number for a smoke test.
6. Confirm the branch and staff send limits with the owner. The initial controls are conservative application limits, not a monetary spend cap.
7. Only after the above checks pass, explicitly approve enabling `SMS_LIVE_ENABLED = "true"` in the production Worker configuration and run the guarded deployment. Keep the flag false until that approval.

## Current limitations / not yet certified

- No automated visitor follow-up SMS schedule is enabled. Scheduled SMS needs an approved trigger, message template, time window, consent policy, queue/retry policy and branch spend budget. The existing 15-minute Cron continues to create staff-only in-app reminders; it must not dispatch SMS.
- No inbound STOP/HELP processing is implemented. Until a supported inbound route is configured, staff must record every opt-out promptly in the SMS consent workspace and stop sending immediately.
- There is no currency-based spend cap or provider-balance threshold yet. The per-branch daily message count is a volume guardrail only.
- Sender ID approval, provider credentials, live callback delivery and handset delivery have not been verified from this repository.
- The first release is one-recipient manual messaging only. No bulk campaigns or arbitrary scheduled campaigns are exposed.

## Arkesel API contract

The Worker calls `POST https://sms.arkesel.com/api/v2/sms/send` with the API key in the `api-key` header, one recipient and `sandbox: false`. It requires Arkesel to return `status: success` and a message ID before reporting acceptance. A successful API response is not a handset delivery receipt; delivery is confirmed only by a verified callback.

References: [Arkesel API documentation](https://developers.arkesel.com/) and [Arkesel SMS API guide](https://arkesel.com/bulk-sms-api-developers-ghana/).
