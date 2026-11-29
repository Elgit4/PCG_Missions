# Arkesel sandbox test setup

This feature provides a single-message **sandbox-only** test path in the non-production Cloudflare Worker.

## What it does

- Uses Arkesel API v2 `POST https://sms.arkesel.com/api/v2/sms/send`.
- Forces `sandbox: true` on the server. The browser cannot change the sender, sandbox flag, callback URL or recipient list.
- Accepts one Ghanaian E.164 recipient (`+233XXXXXXXXX`) and one message of 1–320 characters.
- Uses the fixed sandbox sender ID `PCGMissions` (11 characters).
- Allows only Admin/Pastor and Coordinator through the `sms.sandbox.test` capability.
- Limits each staff profile to five test submissions per 15-minute window.
- Records append-only audit events with a masked recipient, character count, provider status and provider message ID. Message bodies and full phone numbers are not persisted.
- Does not create campaigns, automated sends, bulk sends, reminders, delivery callbacks or a live-send route.

Arkesel documents that sandbox submissions are not billed and are not forwarded to mobile network providers. They validate the API request and provider acceptance, not actual handset delivery.

## Configure preview only

1. Generate/use a dedicated Arkesel sandbox API key in the Arkesel dashboard. Do not reuse a production key.
2. From the `cloudflare` directory, add it as a **preview Worker secret**:

   ```powershell
   npx wrangler secret put ARKESEL_API_KEY --env preview
   ```

3. Paste the sandbox key into the Wrangler prompt. Never put it in a source file, Pages/Vite variable, command-line argument, GitHub issue or commit.
4. Apply the additive D1 migration to the isolated preview database using the repository's preview migration procedure.
5. Deploy the Worker to preview only and verify health, role denial and sandbox acceptance before using the UI.

The Worker returns `SMS_SANDBOX_NOT_CONFIGURED` until the preview secret exists. There is intentionally no production configuration or deployment instruction here.

## Provider contract

The Worker sends `sender`, `message`, a one-item `recipients` array and hard-codes `sandbox: true`. The API key is transmitted only in the `api-key` HTTP header. Provider response bodies are not returned to the browser or written to logs; only a bounded message ID, HTTP status and safe outcome code are retained.

## Next release gates

- Confirm sender-ID behaviour in Arkesel sandbox.
- Implement signed delivery callback verification only after the current callback signing contract is confirmed.
- Reconcile sandbox callback events idempotently against provider IDs created by this application.
- Do not enable live dispatch until consent evidence, opt-out/suppression, sender approval, approval separation, cost controls, retention and negative authorization tests are approved.
