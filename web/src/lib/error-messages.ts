import { AuthClientError } from "./auth";
import { CmiApiError } from "./cmi-api";

function withReference(message: string, requestId: string | null): string {
  return requestId ? `${message} (Reference: ${requestId})` : message;
}

/** Converts transport/auth/API failures into calm, actionable staff-facing copy.
 * Raw server diagnostics are intentionally never shown to end users.
 */
export function formatApplicationError(error: unknown, fallback = "We couldn't complete that action. Please try again."): string {
  if (error instanceof AuthClientError) {
    if (error.status === 0) return "We couldn't connect to the secure sign-in service. Check your internet connection and try again.";
    if (error.status === 400 || error.status === 401) return "The email address or password isn't correct. Check your details and try again. If this is a temporary password you cannot use, choose Forgot password? to request an administrator-approved replacement.";
    if (error.status === 403) return "Your account can't complete this sign-in action. Contact an authorised church administrator.";
    if (error.status === 429) return "Too many sign-in attempts were made. Wait a few minutes before trying again.";
    if (error.status >= 500) return "The secure sign-in service is temporarily unavailable. Please try again shortly.";
    if (error.code === "INVALID_AUTH_RESPONSE") return "The sign-in service returned an unexpected response. Please try again.";
    return fallback;
  }

  if (error instanceof CmiApiError) {
    const reference = error.requestId;
    if (error.code === "ARKESEL_API_KEY_REJECTED") return withReference("Arkesel rejected the preview API key. Check that the Cloudflare preview secret contains the active SMS API key with no extra spaces. Do not rotate the key until its status is confirmed.", reference);
    if (error.code === "ARKESEL_API_KEY_FORBIDDEN") return withReference("Arkesel accepted the key but denied access to the read-only account check. Confirm the key's API permissions with Arkesel support.", reference);
    if (error.code === "ARKESEL_PROVIDER_UNAVAILABLE") return withReference("We couldn't reach Arkesel. No SMS was sent. Check the provider status and try the read-only connection check again.", reference);
    if (error.code === "ARKESEL_PROVIDER_CHECK_FAILED") return withReference("Arkesel did not confirm the connection. The provider returned an unexpected response; no SMS was sent.", reference);
    if (error.code === "ARKESEL_GATEWAY_INACTIVE") return withReference("Arkesel authenticated the request, but the SMS gateway is inactive for this account. Activate the gateway or contact Arkesel support.", reference);
    if (error.code === "ARKESEL_REQUEST_REJECTED") return withReference("Arkesel rejected the sandbox request fields. Confirm that the PCGMissions sender ID is approved and available to this account.", reference);
    if (error.code === "IDEMPOTENCY_NOT_CONFIGURED") return withReference("This action is temporarily unavailable because a required security setting is incomplete. No changes were saved. Contact an authorised administrator.", reference);
    if (error.code === "STAFF_INVITATION_EMAIL_FAILED") return withReference("The staff account was created, but the invitation email wasn't delivered. Don't create the account again. Check the Staff list and resolve the email delivery issue before retrying.", reference);
    if (error.code === "AUTH_EMAIL_NOT_CONFIGURED") return withReference("Staff invitations are temporarily unavailable because email delivery hasn't been configured. No account was created.", reference);
    if (error.code === "STAFF_PROFILE_NOT_FOUND") return withReference("This account hasn't been set up for PCG Missions. Contact an authorised church administrator.", reference);
    if (error.code === "STAFF_ADMIN_ROLE_REVOCATION_REQUIRED") return withReference("This staff member still holds an Admin/Pastor role. Complete the existing two-person role-revocation approval before deleting the account.", reference);
    if (error.code === "STAFF_HAS_ACTIVE_RESPONSIBILITIES") return withReference("Reassign or formally close this staff member's open follow-up/contact work, event duties and sensitive-care assignments before deleting the account.", reference);
    if (error.code === "STAFF_ACTIVE_IN_OTHER_BRANCHES") return withReference("This staff member still has an active role in another branch. Resolve that branch's access before deleting the account.", reference);
    if (error.code === "LAST_ACTIVE_ADMIN_PASTOR_CANNOT_BE_DELETED") return withReference("The last active Admin/Pastor in a branch cannot be deleted. Appoint and approve another Admin/Pastor first.", reference);
    if (error.code === "STAFF_ACCOUNT_ALREADY_DELETED") return withReference("This staff account has already been deleted.", reference);
    if (error.code === "STAFF_ACCOUNT_DELETE_BLOCKED") return withReference("The account could not be deleted because a security or data-integrity safeguard blocked the operation. Review the account's access and operational responsibilities, then resolve the reported restriction first.", reference);
    if (error.code === "INVALID_STAFF_ACCOUNT_DETAILS") return withReference("Check the staff member's full name (2–180 characters), login email, standard role and account-creation reason (10–500 characters after trimming). Admin/Pastor access must use the two-person approval process.", reference);
    if (error.code === "ADMIN_PASTOR_REQUIRES_DUAL_CONTROL") return withReference("Admin/Pastor access cannot be granted during basic account creation. Create the staff account with a standard role, then submit the separate two-person Admin/Pastor access request.", reference);
    if (error.code === "ROLE_NOT_AVAILABLE") return withReference("That staff role is not currently available. Choose one of the standard roles currently shown.", reference);
    if (error.code === "INVALID_STAFF_ACCOUNT_BODY") return withReference("The staff-account form could not be read. Check the required fields and try again.", reference);
    if (error.code === "STAFF_EMAIL_ALREADY_IN_USE") return withReference("A login account already uses this email. The create request was stopped; no second account was created. Use the Admin/Pastor-approved password reset process to issue a new temporary password.", reference);
    if (error.code === "STAFF_AUTH_ADMIN_UNAVAILABLE") return withReference("Secure sign-in setup did not complete. Check the Staff list before retrying so you don't create a duplicate account; contact an authorised administrator if the account is not shown.", reference);
    if (error.code === "STAFF_ACCOUNT_PROVISIONING_FAILED") return withReference("The account could not be fully provisioned. Check the Staff list for an existing account before retrying so you do not create a duplicate account.", reference);
    if (error.code === "STAFF_ACCOUNT_NOT_ACTIVE") return withReference("This staff account is inactive. Contact an authorised church administrator.", reference);
    if (error.code === "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT") return withReference("This staff member must complete the first-login password change before they can be added to a team.", reference);
    if (error.code === "TEAM_MEMBER_ALREADY_ACTIVE") return withReference("This staff member is already on the selected team. Refresh the Teams workspace to see the current membership.", reference);
    if (error.code === "STAFF_NOT_ACTIVE_IN_BRANCH") return withReference("This staff member does not have an active assignment in the selected branch and cannot be added to this team.", reference);
    if (error.code === "NO_ACTIVE_BRANCH") return withReference("Your account doesn't have an active branch assignment. Contact an authorised church administrator.", reference);
    if (error.code === "PASSWORD_SETUP_EXPIRED") return withReference("Your temporary password has expired. Sign-in has been ended for your security. Enter your staff email below to request a replacement; an authorised Admin/Pastor must review the request and issue a new temporary password.", reference);
    if (error.status === 0) return withReference("We couldn't reach the PCG Missions service. Check your internet connection and try again.", reference);
    if (error.status === 401) return withReference("Your session has expired. Sign in again to continue.", reference);
    if (error.status === 403) return withReference("You don't have permission to complete this action. If you believe this is incorrect, contact an administrator.", reference);
    if (error.status === 404) return withReference("We couldn't find that record. It may have been removed or you may no longer have access to it.", reference);
    if (error.status === 409) return withReference("This record has changed or the action conflicts with its current status. Review the latest record and retry only if the action is still needed.", reference);
    if (error.status === 413) return withReference("The selected file or submitted information is too large. Choose a smaller file and try again.", reference);
    if (error.status === 415) return withReference("This file type isn't supported. Choose an approved file format and try again.", reference);
    if (error.status === 422 || error.status === 400) return withReference("Some information is missing or invalid. Review the highlighted fields and try again.", reference);
    if (error.status === 429) return withReference("There have been too many requests. Wait a moment before trying again.", reference);
    if (error.status === 503) return withReference("The service is temporarily unavailable. We couldn't confirm whether the change was saved. Check whether the change appears before trying again; don't submit it again until you've verified its status.", reference);
    if (error.status >= 500) return withReference("The service encountered a problem. We couldn't confirm whether the change was saved. Check whether the change appears before trying again; don't submit it again until you've verified its status.", reference);
    return withReference(fallback, reference);
  }

  if (error instanceof TypeError) return "We couldn't complete the request because of a connection problem. Check your internet connection and try again.";
  return fallback;
}
