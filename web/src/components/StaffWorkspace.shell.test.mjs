import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { insertEmojiAtSelection, resolveChatSelection, sortChatMessagesChronologically } from './ChatWorkspace';

const workspace = readFileSync(new URL('./StaffWorkspace.tsx', import.meta.url), 'utf8');
const operationsWorkspace = readFileSync(new URL('./OperationsWorkspace.tsx', import.meta.url), 'utf8');
const apiClient = readFileSync(new URL('../lib/cmi-api.ts', import.meta.url), 'utf8');
const contactDetail = readFileSync(new URL('./ContactDetailDialog.tsx', import.meta.url), 'utf8');
const theme = readFileSync(new URL('../lib/theme.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../../production.css', import.meta.url), 'utf8');
const sourceStyles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const globalFeedbackStyles = readFileSync(new URL('../global-success-feedback.css', import.meta.url), 'utf8');
const sidebarRedesignStyles = readFileSync(new URL('../sidebar-redesign.css', import.meta.url), 'utf8');
const mobileUsabilityStyles = readFileSync(new URL('../mobile-usability-final.css', import.meta.url), 'utf8');
const mobileWorkspaceStyles = readFileSync(new URL('../mobile-workspace-stability.css', import.meta.url), 'utf8');
const mobileTopbarStyles = readFileSync(new URL('../mobile-topbar-polish.css', import.meta.url), 'utf8');
const shellStyles = readFileSync(new URL('../staff-workspace-refinement.css', import.meta.url), 'utf8');
const chatStyles = readFileSync(new URL('./chat/chat.css', import.meta.url), 'utf8');
const refinementStyles = shellStyles + chatStyles;
const appEntry = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8');
const smsLiveWorkspace = readFileSync(new URL('./SmsLiveWorkspace.tsx', import.meta.url), 'utf8');
const chatWorkspace = readFileSync(new URL('./ChatWorkspace.tsx', import.meta.url), 'utf8');
const teamWorkspace = readFileSync(new URL('./TeamAdministrationWorkspace.tsx', import.meta.url), 'utf8');
const mobileFirstStyles = readFileSync(new URL('../mobile-first-final.css', import.meta.url), 'utf8');
const staffLoginStyles = readFileSync(new URL('./StaffLogin.css', import.meta.url), 'utf8');

describe('staff workspace shell layout contract', () => {
  it('keeps the attribution in the desktop sidebar and out of the page footer', () => {
    const sidebar = workspace.match(/<aside\s+id="cmi-workspace-sidebar"[\s\S]*?<\/aside>/)?.[0] ?? '';
    expect(sidebar).toContain('cmi-sidebar-attribution');
    expect(workspace).not.toContain('cmi-footer');
    expect(workspace).not.toMatch(/<footer[\s>]/);
  });

  it('groups the mobile brand and workspace controls into one topbar', () => {
    const topbar = workspace.match(/<header className="cmi-topbar">([\s\S]*?)<\/header>/)?.[1] ?? '';
    expect(topbar).toContain('cmi-mobile-brand');
    expect(topbar).toContain('cmi-topbar-actions');
    expect(topbar).toContain('<ThemeToggle');
    expect(topbar).not.toContain('Refresh workspace');
    expect(workspace).toContain('onTouchEnd={(event) => {');
    expect(theme).toContain('aria-pressed={theme === "dark"}');
    expect(theme).toContain('aria-label={nextLabel}');
  });

  it('preserves mobile bottom navigation and safe-area content clearance', () => {
    expect(workspace).toContain('className="cmi-mobile-nav"');
    expect(styles).toMatch(/\.cmi-content\s*\{[^}]*padding-bottom:[^}]*env\(safe-area-inset-bottom\)/s);
  });
});

describe('staff workspace mobile refinements', () => {
  it('groups notifications and refresh separately from install and theme controls', () => {
    const start = workspace.indexOf('<header className="cmi-topbar">');
    const end = workspace.indexOf('</header>', start);
    const topbar = workspace.slice(start, end);
    expect(topbar).toContain('cmi-topbar-action-group-activity');
    expect(topbar).toContain('cmi-topbar-action-group-display');
    expect(topbar).toContain('aria-label="Notifications"');
    expect(workspace).toContain('cmi-pull-refresh-status');
    expect(topbar).toContain('Display and app settings');
    expect(refinementStyles).toContain('grid-template-areas:');
    expect(appEntry).toContain('./staff-workspace-refinement.css');
  });

  it('keeps More as a full page rather than a floating navigation sheet', () => {
    expect(workspace).toContain('cmi-more-page');
    expect(workspace).not.toContain('className="cmi-mobile-more"');
    expect(workspace).not.toContain('showMobileMore');
  });

  it('centres the contact record and separates outcomes from authors and activity labels', () => {
    expect(contactDetail).toContain('function outcomeLabel');
    expect(contactDetail).toContain('Contact made');
    expect(contactDetail).toContain('cmi-detail-entry-heading');
    expect(contactDetail).toContain('cmi-detail-outcome');
    expect(contactDetail).toContain('cmi-detail-report-body');
    expect(refinementStyles).toContain('translate(-50%,-50%)');
    expect(refinementStyles).toMatch(/white-space:pre-wrap/);
    expect(refinementStyles).toMatch(/font-size:13px/);
  });

  it('explains device-based contact messaging while keeping central SMS dispatch disabled', () => {
    expect(smsLiveWorkspace).toContain('Central SMS sending is disabled');
    expect(smsLiveWorkspace).toContain('Device messaging only');
    expect(smsLiveWorkspace).toContain('open the contact record and use Open messages');
    expect(smsLiveWorkspace).toContain('uses your SIM');
    expect(smsLiveWorkspace).not.toContain('api.sendSmsLive');
    expect(smsLiveWorkspace).not.toContain('Send SMS');
  });
});

it('keeps the current page title visible beneath the compact mobile brand row', () => {
  expect(styles).toMatch(/\.cmi-topbar-heading\s*\{\s*display:\s*contents/s);
  expect(styles).toMatch(/\.cmi-topbar-heading\s*>\s*h1\s*\{[^}]*display:\s*block/s);
});


it('expires the staff session when the task contact picker receives HTTP 401', () => {
  const pickerStart = workspace.indexOf(
    'api.listContacts(branchId, {',
    workspace.indexOf('debouncedTaskContactQuery'),
  );
  const pickerEnd = workspace.indexOf('const availablePages', pickerStart);
  const picker = workspace.slice(pickerStart, pickerEnd);
  expect(picker).toContain('error instanceof CmiApiError && error.status === 401');
  expect(picker).toContain('expireSession();');
});

it('ignores stale contact and follow-up pagination after a new workspace query or refresh', () => {
  expect(workspace).toContain('const paginationVersion = useRef(0)');
  expect(workspace).toContain('const requestId = ++paginationVersion.current');
  expect(workspace).toContain('if (requestId !== paginationVersion.current) return');
  expect(workspace).toContain('paginationVersion.current += 1;');
  expect(workspace).toContain('setLoadingMore(false);');
});

it('invalidates in-flight pagination before a manual workspace refresh', () => {
  const refresh = workspace.slice(
    workspace.indexOf('const refresh = async () =>'),
    workspace.indexOf('const createStaffAccount ='),
  );
  expect(refresh).toContain('paginationVersion.current += 1');
  expect(refresh).toContain('setLoadingMore(false)');
});

it('uses a one-time private credential handoff and never emails staff invitations', () => {
  const createHandler = workspace.slice(
    workspace.indexOf('const createStaffAccount ='),
    workspace.indexOf('const deleteStaffAccount ='),
  );
  expect(createHandler).not.toContain('invitation_email_sent');
  expect(createHandler).toContain('result.data.manual_handoff_required && result.data.temporary_password');
  expect(createHandler).toContain('setCredentialHandoff({');
  expect(createHandler).toContain('no invitation email was sent');
  expect(createHandler).toContain('a failed refresh must never turn a successful create into an apparent failure');
  expect(createHandler).toContain('The create request may have reached the server even though its response was not received.');
  expect(createHandler).toContain('error.code === "STAFF_EMAIL_ALREADY_IN_USE"');
  expect(createHandler).toContain('No second account was created.');
  expect(createHandler).toContain('Admin/Pastor-approved password reset process');
  expect(createHandler).toContain('use Forgot password and the Admin/Pastor Access requests approval flow');
  expect(createHandler).toContain('Do not create the account again');
  expect(workspace).toContain('PCG Missions will not send an invitation email');
  expect(workspace).toContain('<Dialog.Root');
  expect(workspace).toContain('<Dialog.Overlay className="cmi-credential-backdrop"');
  expect(workspace).toContain('<Dialog.Content');
  expect(workspace).toContain('<Dialog.Title asChild>');
  expect(workspace).toContain('<Dialog.Description asChild>');
  expect(workspace).toContain('Close & clear credential');
  expect(workspace).toContain('setCredentialHandoff(null)');
  expect(workspace).toContain('Clipboard access is unavailable');
  expect(workspace).toContain('role="status"');
  expect(sourceStyles).toMatch(/\.cmi-credential-dialog\s*\{[^}]*position:\s*fixed/s);
  expect(sourceStyles).toContain('bottom: 10px');
});

it('handles password-reset approval when notification delivery fails', () => {
  const reviewHandler = workspace.slice(
    workspace.indexOf('const reviewPasswordReset ='),
    workspace.indexOf('const loadMoreContacts ='),
  );
  expect(reviewHandler).toContain('result.data.temporary_password_sent');
  expect(reviewHandler).toContain('result.data.manual_handoff_required && result.data.temporary_password');
  expect(reviewHandler).toContain('setCredentialHandoff({');
  expect(reviewHandler).toContain('email was not delivered');
  expect(reviewHandler).toContain('setResetRequests((current) => current.filter');
});

it('shows the Arkesel sandbox workspace only when the branch capability is present', () => {
  expect(workspace).toContain('hasCapability(session, "sms.sandbox.test", branchId)');
  expect(workspace).toContain('if (canTestSmsSandbox) pages.push("SMS sandbox")');
  expect(workspace).toContain('page === "SMS sandbox" && availablePages.includes("SMS sandbox")');
  expect(workspace).toContain('SmsSandboxWorkspace');
});

describe('contact history attribution and assignment provenance', () => {
  it('clears all private history before loading a different contact record', () => {
    const loadStart = contactDetail.indexOf('setLoading(true);');
    const requestsStart = contactDetail.indexOf('const noteRequest = canReadNotes', loadStart);
    const resetBlock = contactDetail.slice(loadStart, requestsStart);
    for (const reset of ['setNotes([])', 'setInteractions([])', 'setAssignmentHistory([])', 'setFollowUpReports([])']) {
      expect(resetBlock).toContain(reset);
    }
  });

  it('loads and presents the contact assignment audit trail', () => {
    expect(contactDetail).toContain('api.listContactAssignmentHistory(branchId, initialContact.id)');
    expect(contactDetail).toContain('RESPONSIBILITY HISTORY');
    expect(contactDetail).toContain('entry.actor_name');
    expect(contactDetail).toContain('entry.assignee_name');
    expect(contactDetail).toContain('entry.team_name');
    expect(contactDetail).toContain('entry.reason');
    expect(contactDetail).toContain('entry.action === "ended_early" ? "Handoff ended early for "');
  });

  it('identifies who recorded ordinary contact notes and interactions', () => {
    expect(contactDetail).toContain('note.author_name');
    expect(contactDetail).toContain('interaction.actor_name');
    expect(contactDetail).toContain('Recorded by');
  });
});

describe('contact responsibility and follow-up workload presentation', () => {
  it('shows the current contact responsibility supplied by the scoped Worker projection', () => {
    expect(contactDetail).toContain('Current responsibility');
    expect(contactDetail).toContain('contact.current_assignment.label');
    expect(contactDetail).toContain('contact.current_assignment.starts_at');
  });

  it('uses four counted primary task filters and keeps less common statuses secondary', () => {
    expect(workspace).toContain('cmi-followup-primary-filters');
    expect(workspace).toContain('>Open <span>{openTasks.length}</span>');
    expect(workspace).toContain('>Today <span>{dueTodayTaskCount}</span>');
    expect(workspace).toContain('>Later <span>{upcomingTaskCount}</span>');
    expect(workspace).toContain('>Done <span>{completedTaskCount}</span>');
    expect(workspace).toContain('cmi-followup-secondary-filters');
    expect(workspace).not.toContain('These figures cover');
    expect(workspace).not.toContain('cmi-followup-summary-note');
  });

  it('loads all task states before applying the local follow-up filters', () => {
    expect(workspace).toContain('status: "all"');
    expect(workspace).toContain('taskStatusFilter === "completed"');
    expect(workspace).toContain('>Done <span>{completedTaskCount}</span>');
    expect(apiClient).toContain('status?: "all" | FollowUpTask["status"]');
  });

  it('shows each task contact and the responsible staff member or team', () => {
    expect(workspace).toContain('task.preferred_name?.trim()');
    expect(workspace).toContain('"Assigned to " + task.assignee_name');
    expect(workspace).toContain('"Team · " + task.team_name');
    expect(workspace).toContain('"Unassigned · management queue"');
    expect(workspace).toContain('task.completed_at');
  });

  it('prioritizes urgent tasks before lower-priority tasks and uses human-readable labels', () => {
    expect(workspace).toContain('const priorityOrder = a.priority - b.priority');
    expect(workspace).toContain('function priorityLabel(priority: number)');
    expect(workspace).toContain('1: "Urgent"');
  });

  it('interprets all follow-up due times in the branch timezone rather than the device timezone', () => {
    expect(workspace).toContain('branchLocalInputToIso(dueInput, branchTimeZone)');
    expect(contactDetail).toContain('branchLocalInputToIso(rawNextAction, timeZone)');
    expect(workspace).toContain('Times are interpreted in the branch timezone');
    expect(contactDetail).toContain('Times are interpreted in the branch timezone');
  });

  it('keeps report next actions actionable instead of leaving them as an untracked date', () => {
    expect(contactDetail).toContain('A next action and its due date must be entered together');
    expect(contactDetail).toContain('For no response or further follow-up, record the next action');
    expect(contactDetail).toContain('result.data.followup_task_id');
    expect(contactDetail).toContain('Scheduled as a follow-up task');
    expect(apiClient).toContain('followup_task_id?: string | null');
  });
});

it('replaces staff deactivation/reactivation controls with an irreversible delete confirmation', () => {
  expect(workspace).toContain('setStaffDeleteConfirmation');
  expect(workspace).toContain('staffDeleteConfirmation !== "DELETE"');
  expect(workspace).toContain('Permanently delete account');
  expect(workspace).toContain('Permanent deletion:');
  expect(workspace).not.toContain('Deactivate');
  expect(workspace).not.toContain('Reactivate');
  expect(workspace).not.toContain('updateStaffAccountStatus');
});

it('uses the authenticated DELETE endpoint for staff accounts', () => {
  expect(apiClient).toContain('deleteStaffAccount(');
  expect(apiClient).toContain('method: "DELETE"');
  expect(apiClient).toContain('/accounts');
  expect(apiClient).not.toMatch(/deactivate\|reactivate/);
});


describe('Telegram-inspired workspace navigation', () => {
  const sidebarStyles = readFileSync(new URL('../sidebar-redesign.css', import.meta.url), 'utf8');

  it('keeps the new sidebar capability-filtered and grouped', () => {
    expect(workspace).toContain('availablePages.filter((item)');
    expect(workspace).toContain('const filteredNavigationSections = navigationSections');
    expect(workspace).toContain('navigationLabel(item).toLowerCase().includes');
    expect(workspace).toContain('cmi-sidebar-no-results');
    expect(workspace).toContain('aria-current={page === item ? "page" : undefined}');
  });

  it('provides a local navigation-only search and reversible desktop collapse', () => {
    expect(workspace).toContain('aria-label="Filter navigation"');
    expect(workspace).toContain('aria-label="Clear navigation filter"');
    expect(workspace).toContain('setSidebarCollapsed((value) => !value)');
    expect(sidebarStyles).toContain('.cmi-telegram-shell.is-sidebar-collapsed');
    expect(sidebarStyles).toContain('.cmi-sidebar-search');
  });

  it('keeps the task list to four counted primary filters with secondary filters available', () => {
    expect(workspace).toContain('cmi-followup-primary-filters');
    for (const label of ['Open', 'Today', 'Later', 'Done']) expect(workspace).toContain('>' + label + ' <span>');
    expect(workspace).toContain('cmi-followup-secondary-filters');
    expect(workspace).not.toContain('cmi-followup-summary-note');
    expect(workspace).not.toContain('These figures cover');
  });

  it('provides contact owner filters, row-level communication actions and a compact contact sheet', () => {
    expect(workspace).toContain('Filter contacts by owner');
    expect(workspace).toContain('setContactOwnerFilter("unassigned")');
    expect(workspace).toContain('setContactOwnerFilter("mine")');
    expect(workspace).toContain('Open messaging options for');
    expect(workspace).toContain('href={"tel:" + contact.phone_e164}');
    expect(workspace).toContain('cmi-contact-create-form');
    expect(workspace).toContain('className="cmi-contact-more-details"');
  });

  it('uses a shared pull-to-refresh gesture rather than a header refresh button', () => {
    expect(workspace).toContain('onTouchStart={(event) => {');
    expect(workspace).toContain('startedInInteractiveRegion');
    expect(workspace).toContain('setWorkspaceRefreshVersion((version) => version + 1)');
    expect(workspace).toContain('void refresh()');
    expect(workspace).not.toContain('aria-label="Refresh workspace"');
    expect(workspace).toContain('key={branchId + ":events:" + workspaceRefreshVersion}');
  });

  it('opens More as a full workspace page instead of stacking a navigation sheet', () => {
    expect(workspace).toContain('className="cmi-mobile-nav"');
    expect(workspace).toContain('page === "More"');
    expect(workspace).toContain('onClick={() => setPage("More")}');
    expect(workspace).toContain('cmi-more-page');
    expect(workspace).toContain('className="cmi-more-page-signout"');
    expect(workspace).not.toContain('className="cmi-mobile-more"');
    expect(workspace).not.toContain('showMobileMore');
    expect(mobileWorkspaceStyles).toContain('.cmi-mobile-nav {');
    expect(mobileWorkspaceStyles).toContain('position: fixed !important;');
    expect(mobileWorkspaceStyles).not.toContain('.cmi-telegram-sidebar.is-mobile-open');
    expect(mobileWorkspaceStyles).not.toContain('.cmi-sidebar-mobile-trigger');
    expect(workspace).toContain('navigationIcon(item, 19)');
  });

  it('closes transient contact, task, staff and credential panels on navigation', () => {
    const start = workspace.indexOf('const setPage = useCallback');
    const end = workspace.indexOf('}, [availablePages, navigationStorageKey]);', start);
    const handler = workspace.slice(start, end);
    for (const close of ['setSelectedContact(null)', 'setShowContactForm(false)', 'setShowTaskForm(false)', 'setShowStaffForm(false)', 'setCredentialHandoff(null)']) {
      expect(handler).toContain(close);
    }
    expect(workspace).toContain('StaffNotificationCenter key={`');
    expect(workspace).toContain('workspaceRefreshVersion');
  });

  it('retains the PCG colour system and reduced-motion support', () => {
    expect(sidebarStyles).toContain('background: #172638');
    expect(sidebarStyles).toContain('#72a6e2');
    expect(sidebarStyles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(sidebarStyles).not.toContain('purple');
  });

  it('hides the sidebar scrollbar while preserving native overflow scrolling', () => {
    expect(sidebarStyles).toContain('scrollbar-width: none');
    expect(sidebarStyles).toContain('-ms-overflow-style: none');
    expect(sidebarStyles).toContain('.cmi-sidebar-navigation::-webkit-scrollbar');
    expect(sidebarStyles).toContain('overscroll-behavior: contain');
    expect(sidebarStyles).toContain('overflow-y: auto');
  });

  it('uses a restrained frosted-glass surface with reduced-transparency fallbacks', () => {
    expect(sidebarStyles).toContain('backdrop-filter: blur(24px) saturate(165%)');
    expect(sidebarStyles).toContain('background: color-mix(in srgb, var(--cmi-surface) 78%, transparent) !important');
    expect(sidebarStyles).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(sidebarStyles).not.toContain('purple');
  });

  it('uses a valid non-interactive wrapper for the navigation search controls', () => {
    expect(workspace).toContain('<div className="cmi-sidebar-search">');
    expect(workspace).not.toContain('<label className="cmi-sidebar-search">');
  });
});


function luminance(hex) {
  const values = hex.replace("#", "").match(/../g).map((part) => parseInt(part, 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

function contrastRatio(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

it('meets WCAG AA contrast for primary and secondary sidebar text', () => {
  expect(contrastRatio("#c0ccda", "#172638")).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio("#8fa2b8", "#172638")).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio("#9aacc0", "#203247")).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio("#f5f9ff", "#263f5b")).toBeGreaterThanOrEqual(4.5);
  expect(sidebarRedesignStyles).toContain(":focus-visible");
});


describe('staff account creation validation', () => {
  it('validates normalized form values before acquiring the mutation lock or calling the API', () => {
    const handlerStart = workspace.indexOf('const createStaffAccount = async');
    const handlerEnd = workspace.indexOf('const deleteStaffAccount = async', handlerStart);
    const handler = workspace.slice(handlerStart, handlerEnd);
    const validation = handler.indexOf('validateStaffAccountCreateInput(input)');
    const mutationLock = handler.indexOf('staffMutationInFlight.current = true');
    expect(workspace).toContain('import { validateStaffAccountCreateInput } from "../lib/staff-account-validation"');
    expect(validation).toBeGreaterThanOrEqual(0);
    expect(mutationLock).toBeGreaterThan(validation);
    expect(handler).toContain('setActionError(validationError.message)');
  });
});

describe('mobile More menu account actions', () => {
  it('removes sign-out from the mobile top bar and exposes it in More', () => {
    const topbarStart = workspace.indexOf('<header className="cmi-topbar">');
    const topbarEnd = workspace.indexOf('</header>', topbarStart);
    const topbar = workspace.slice(topbarStart, topbarEnd);
    const morePageStart = workspace.indexOf("cmi-more-page");
    const morePageEnd = workspace.indexOf('{page === "Overview"', morePageStart);
    const morePage = workspace.slice(morePageStart, morePageEnd);
    expect(topbar).not.toContain('cmi-mobile-signout');
    expect(morePage).toContain('className="cmi-more-page-signout"');
    expect(morePage).toContain('onClick={() => void signOut()} disabled={signingOut}');
    expect(morePage).toContain('Sign out');
    expect(workspace).toContain('mobilePrimaryPages.length + 1');
  });
});


describe("contact assignment target eligibility", () => {
  it("keeps direct contact owners limited to staff with branch or assigned contacts.read access", () => {
    expect(contactDetail).toContain('CONTACT_ASSIGNABLE_DIRECT_ROLE_CODES');
    expect(contactDetail).toContain('"admin_pastor", "coordinator", "field_worker", "follow_up_volunteer"');
    expect(contactDetail).toContain('function isEligibleContactAssignee(member: StaffDirectoryEntry)');
    const helperStart = contactDetail.indexOf('function isEligibleContactAssignee');
    const helperEnd = contactDetail.indexOf('function teamHasEligibleContactLeader', helperStart);
    const directHelper = contactDetail.slice(helperStart, helperEnd);
    expect(directHelper).toContain('isEligibleContactAssignee');
    expect(directHelper).not.toContain('"team_leader"');
    expect(directHelper).not.toContain('"prayer_intercessor"');
  });

  it("keeps Team Leader responsibility on eligible team targets rather than direct staff ownership", () => {
    expect(contactDetail).toContain('function teamHasEligibleContactLeader');
    expect(contactDetail).toContain('team.has_eligible_contact_leader === true');
    expect(contactDetail).toContain('teams.filter((team) => teamHasEligibleContactLeader(team))');
    expect(contactDetail).toContain('staffMembers.filter((member) => isEligibleContactAssignee(member))');
  });
});

describe('contact record responsive layout', () => {
  it('keeps contact fields in readable horizontal label/value rows on phones', () => {
    expect(mobileUsabilityStyles).toContain('.cmi-content .cmi-table tbody tr');
    expect(mobileUsabilityStyles).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(mobileUsabilityStyles).toContain('grid-template-columns: 92px minmax(0, 1fr)');
    expect(mobileUsabilityStyles).toContain('overflow-wrap: break-word');
    expect(mobileUsabilityStyles).toContain('font-size: 15px !important');
  });

  it('prevents the contact detail title and actions from colliding on narrow screens', () => {
    expect(mobileUsabilityStyles).toContain('.cmi-detail-header-actions');
    expect(mobileUsabilityStyles).toContain('flex-wrap: wrap');
    expect(mobileUsabilityStyles).toContain('max-width: 180px');
    expect(mobileUsabilityStyles).toContain('@media (max-width: 360px)');
  });
});

describe("follow-up assignment target eligibility", () => {
  it("limits task assignee choices to roles that can read and execute follow-up work", () => {
    const helperStart = workspace.indexOf("const FOLLOWUP_TASK_ELIGIBLE_ROLE_CODES");
    const helperEnd = workspace.indexOf("function WorkspaceSkeleton", helperStart);
    const eligibilityHelper = workspace.slice(helperStart, helperEnd);
    expect(eligibilityHelper).toContain('"admin_pastor"');
    expect(eligibilityHelper).toContain('"coordinator"');
    expect(eligibilityHelper).toContain('"team_leader"');
    expect(eligibilityHelper).toContain('"field_worker"');
    expect(eligibilityHelper).toContain('"follow_up_volunteer"');
    expect(eligibilityHelper).not.toContain('"prayer_intercessor"');
    expect(workspace).toContain("staffMembers.filter(isEligibleFollowupTaskStaff)");
    expect(workspace).toContain("isEligibleFollowupTaskStaff(member)");
  });

  it("only offers follow-up teams with a server-verified eligible leader", () => {
    expect(workspace).toContain("function isEligibleFollowupTaskTeam(team: TeamRecord)");
    expect(workspace).toContain("team.has_eligible_followup_leader === true");
    expect(workspace).toContain("teams.filter(isEligibleFollowupTaskTeam)");
    expect(workspace).toContain("isEligibleFollowupTaskTeam(team)");
    expect(workspace).not.toContain("teams.filter((team) => team.is_active)");
    expect(contactDetail).toContain("team.has_eligible_contact_leader === true");
  });
});

describe("Contacts and follow-up visual hierarchy", () => {
  const workspacePolish = readFileSync(new URL("../workspace-layout-polish.css", import.meta.url), "utf8");

  it("presents four follow-up workload metrics in an even desktop grid with compact mobile layouts", () => {
    expect(workspacePolish).toContain("grid-template-columns: repeat(4, minmax(0, 1fr))");
    expect(workspacePolish).toContain(".cmi-followup-summary > article");
    expect(workspacePolish).toContain("@media (max-width: 1050px)");
    expect(workspacePolish).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  });

  it("makes follow-up filters readable, responsive and keyboard-visible", () => {
    expect(workspacePolish).toContain(".cmi-followup-toolbar .cmi-operations-tabs");
    expect(workspacePolish).toContain('button[aria-pressed="true"]');
    expect(workspacePolish).toContain(".cmi-followup-toolbar .cmi-operations-tabs button:focus-visible");
    expect(workspacePolish).toContain("@media (max-width: 380px)");
  });

  it("improves contact search and table hierarchy without changing contact data access", () => {
    expect(workspacePolish).toContain(".cmi-search:focus-within");
    expect(workspacePolish).toContain(".cmi-table-wrap:has(.cmi-contact-open)");
    expect(workspacePolish).toContain(".cmi-contact-open:focus-visible");
    expect(workspace).toContain('aria-label="Search contacts by first name"');
    expect(workspace).toContain("visibleContacts.map((contact)");
    expect(workspace).toContain('<th scope="col">ASSIGNED TO</th>');
    expect(workspace).toContain('data-label="Assigned to"');
    expect(workspace).toContain('contact.current_assignment?.label ?? contact.current_followup_assignment?.label ?? "Unassigned"');
    expect(workspace).toContain('Open follow-up');
    expect(workspace).toContain('contact.current_followup_assignment.label');
  });
});


describe('follow-up task card responsive actions', () => {
  it('uses a dedicated card layout for every follow-up task instead of the shared flex row', () => {
    expect(workspace).toContain('className="cmi-task-list cmi-followup-task-list"');
    expect(workspace).toContain('className="cmi-task-row cmi-followup-task-row"');
    expect(mobileWorkspaceStyles).toContain('.cmi-followup-task-row {');
    expect(mobileWorkspaceStyles).toContain('grid-template-areas:');
  });

  it('keeps status and all task actions inside the available card width on phones', () => {
    const actionRules = mobileWorkspaceStyles.slice(
      mobileWorkspaceStyles.indexOf('.cmi-followup-task-row > .cmi-task-actions {'),
      mobileWorkspaceStyles.indexOf('.cmi-followup-task-row .cmi-task-actions .cmi-button,'),
    );
    expect(actionRules).toContain('width: 100%');
    expect(actionRules).toContain('max-width: 100%');
    expect(actionRules).toContain('margin: 2px 0 0 !important');
    expect(mobileWorkspaceStyles).toContain('flex-wrap: wrap');
    expect(mobileWorkspaceStyles).toContain('min-height: 44px');
    expect(mobileWorkspaceStyles).toContain('grid-area: handoff');
  });

  it('exposes the complete assigned-task lifecycle in the workspace', () => {
    expect(workspace).toContain('updateTaskStatus(task, "cancelled")');
    expect(workspace).toContain('updateTaskStatus(task, "open")');
    expect(workspace).toContain('Cancel task');
    expect(workspace).toContain('Reopen task');
    expect(workspace).toContain('Cancel this follow-up task?');
    expect(workspace).toContain('Follow-up task cancelled. Its history has been retained.');
    expect(workspace).toContain('Follow-up task reopened and returned to the active queue.');
  });

  it('allows long task notes and assignment metadata to wrap without widening the card', () => {
    expect(mobileWorkspaceStyles).toContain('white-space: normal');
    expect(mobileWorkspaceStyles).toContain('overflow-wrap: anywhere');
    expect(mobileWorkspaceStyles).toContain('min-width: 0');
  });
});


describe('broader mobile card and action layouts', () => {
  it('groups every event-card action in a bounded responsive action row', () => {
    expect(operationsWorkspace).toContain('className="cmi-task-row cmi-operations-event-row"');
    expect(operationsWorkspace).toContain('className="cmi-operations-card-actions"');
    expect(mobileWorkspaceStyles).toContain('.cmi-operations-card-actions {');
    expect(mobileWorkspaceStyles).toContain('.cmi-operations-list .cmi-task-row > .cmi-button');
    expect(mobileWorkspaceStyles).toContain('min-height: 44px');
  });

  it('places team member actions and inline confirmations below the identity row on phones', () => {
    expect(mobileWorkspaceStyles).toContain('.cmi-structure-person {');
    expect(mobileWorkspaceStyles).toContain('grid-template-areas:');
    expect(mobileWorkspaceStyles).toContain('grid-area: actions');
    expect(mobileWorkspaceStyles).toContain('grid-area: confirm');
    expect(mobileWorkspaceStyles).toContain('.cmi-structure-person > .cmi-inline-confirm');
  });

  it('allows team metrics to wrap into a two-column phone layout', () => {
    expect(mobileWorkspaceStyles).toContain('.cmi-structure-metrics {');
    expect(mobileWorkspaceStyles).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
  });
});


describe('staff account directory responsive alignment', () => {
  const staffStart = workspace.indexOf('{page === "Staff" && canReadStaffDirectory');
  const staffEnd = workspace.indexOf('{page === "Contacts"', staffStart);
  const staffView = workspace.slice(staffStart, staffEnd);

  it('shows only staff names in the collapsed directory and opens profile actions on selection', () => {
    const cardStart = staffView.indexOf('{visibleStaffMembers.map((member)');
    const cardEnd = staffView.indexOf('{!staffMembers.length', cardStart);
    const staffCards = staffView.slice(cardStart, cardEnd);

    expect(staffView).toContain('cmi-staff-accounts-panel');
    expect(staffView).toContain('cmi-staff-name-list');
    expect(staffCards).toContain('cmi-staff-name-trigger');
    expect(staffCards).toContain('aria-expanded={isExpanded}');
    expect(staffCards).toContain('hidden={!isExpanded}');
    expect(staffCards).toContain('cmi-staff-detail-panel');
    expect(staffCards).not.toContain('cmi-staff-account-summary');
    expect(staffCards).not.toContain('cmi-staff-account-role-count');
    expect(staffCards).toContain('aria-label={`${isExpanded ? "Hide actions for" : "Manage"} ${member.full_name}`}');
  });

  it('keeps role assignment, role removal, elevation review and account deletion wired', () => {
    expect(staffView).toContain('cmi-staff-role-management');
    expect(staffView).toContain('cmi-staff-role-list');
    expect(staffView).toContain('setRoleAction({ profileId: member.id, action: role.code === "admin_pastor" ? "revoke_admin" : "revoke"');
    expect(staffView).toContain('action: "assign"');
    expect(staffView).toContain('action: "elevate"');
    expect(staffView).toContain('onSubmit={submitStaffRoleAction}');
    expect(staffView).toContain('onSubmit={deleteStaffAccount}');
    expect(staffView).toContain('Permanently delete account');
  });

  it('styles the name-first directory for desktop, mobile and dark theme', () => {
    expect(refinementStyles).toContain('.cmi-telegram-shell .cmi-content .cmi-staff-name-list');
    expect(refinementStyles).toContain('.cmi-telegram-shell .cmi-content .cmi-staff-name-trigger:focus-visible');
    expect(refinementStyles).toContain('.cmi-telegram-shell .cmi-content .cmi-staff-detail-panel[hidden]');
    expect(refinementStyles).toContain('@media(max-width:820px)');
    expect(refinementStyles).toContain('@media(max-width:360px)');
    expect(refinementStyles).toContain('html[data-theme=dark] .cmi-telegram-shell .cmi-content .cmi-staff-name-trigger');
    expect(appEntry).toContain('./staff-workspace-refinement.css');
  });
});


describe('mobile scrollbar and app-wide success feedback', () => {
  it('hides mobile scrollbar tracks without disabling native scrolling', () => {
    expect(globalFeedbackStyles).toContain('@media (max-width: 820px)');
    expect(globalFeedbackStyles).toContain('scrollbar-width: none !important');
    expect(globalFeedbackStyles).toContain('::-webkit-scrollbar');
    expect(globalFeedbackStyles).not.toContain('overflow: hidden;');
    expect(globalFeedbackStyles).not.toContain('overflow-x: hidden;');
    expect(globalFeedbackStyles).not.toContain('overflow-y: hidden;');
  });

  it('applies one animated success treatment to staff and authentication feedback', () => {
    for (const selector of [
      '.cmi-success-note',
      '.cmi-feedback-card.is-success',
      '.cmi-detail-notice',
      '.pcg-auth-message.pcg-auth-notice',
      '.cmi-sms-sandbox-feedback.is-success',
      '.cmi-credential-copy-success',
    ]) {
      expect(globalFeedbackStyles).toContain(selector);
    }
    expect(globalFeedbackStyles).toContain('@keyframes pcg-success-enter');
    expect(globalFeedbackStyles).toContain('@keyframes pcg-success-check');
    expect(globalFeedbackStyles).toContain('@media (prefers-reduced-motion: reduce)');
  });
});



describe('compact mobile top bar', () => {
  it('keeps the ministry brand and utility actions on a single aligned row', () => {
    expect(mobileTopbarStyles).toContain('grid-template-areas:');
    expect(mobileTopbarStyles).toContain('"brand actions"');
    expect(mobileTopbarStyles).toContain('"title title"');
    expect(mobileTopbarStyles).toContain('flex-wrap: nowrap !important');
    expect(mobileTopbarStyles).toContain('background: transparent !important');
    expect(mobileTopbarStyles).toContain('.cmi-topbar-action-group-activity > .cmi-icon-action');
  });

  it('retains the notification, PWA install and theme controls while removing redundant mobile refresh', () => {
    expect(mobileTopbarStyles).toContain('.cmi-notification-trigger');
    expect(mobileTopbarStyles).toContain('.pcg-pwa-install-trigger-compact');
    expect(mobileTopbarStyles).toContain('.cmi-theme-toggle');
    expect(workspace).toContain('onTouchEnd={(event) => {');
    expect(workspace).not.toContain('aria-label="Refresh workspace"');
    expect(workspace).toContain('cmi-pull-refresh-status');
  });
});


describe('contact capture retry accounting', () => {
  it('keeps contact list upsert separate from new-contact totals on idempotent replay', () => {
    const start = workspace.indexOf('const createContact =');
    const end = workspace.indexOf('const createTask =', start);
    const handler = workspace.slice(start, end);
    expect(handler).toContain('result.idempotent_replay');
    expect(handler).toContain('if (!result.idempotent_replay)');
    expect(handler).toContain('setContacts((current) => [result.data, ...current.filter((item) => item.id !== result.data.id)])');
    expect(apiClient).toContain('idempotent_replay?: boolean');
  });

  it('describes the password reset queue as authoritative even when alerts are not delivered', () => {
    expect(workspace).toContain('Notifications are only an alert; this list remains the source of truth for pending reviews.');
  });

  it("hides password-reset review actions for the requester's own identity", () => {
    expect(workspace).toContain('request.target_profile_id === session.staff.id');
    expect(workspace).toContain('A different active Admin/Pastor must review it.');
  });
});


describe('contact activity retry and duplicate protection', () => {
  it('retains note and interaction request keys after uncertain failures and upserts successful replays', () => {
    expect(contactDetail).toContain('const noteRequest = useRef<{ fingerprint: string; id: string } | null>(null)');
    expect(contactDetail).toContain('const interactionRequest = useRef<{ fingerprint: string; id: string; occurredAt: string } | null>(null)');
    expect(contactDetail).toContain('api.createContactNote(branchId, contact.id, { body }, noteRequest.current.id)');
    expect(contactDetail).toContain('api.createContactInteraction(branchId, contact.id, stableInput, interactionRequest.current.id)');
    expect(contactDetail).toContain('occurredAt: input.occurred_at ?? new Date().toISOString()');
    expect(contactDetail).toContain('const stableInput = { ...input, occurred_at: interactionRequest.current.occurredAt }');
    expect(contactDetail).toContain('current.filter((item) => item.id !== result.data.id)');
    expect(contactDetail).toContain('No duplicate was created.');
    expect(apiClient).toContain('createContactNote(branchId: string, contactId: string, input: ContactNoteCreateInput, idempotencyKey: string)');
    expect(apiClient).toContain('idempotencyKey },');
    expect(apiClient).toContain('client_request_id');
  });

  it('keeps the request key when the write fails and only clears it on a confirmed success', () => {
    const note = contactDetail.slice(contactDetail.indexOf('const createNote ='), contactDetail.indexOf('const assignContact ='));
    const interaction = contactDetail.slice(contactDetail.indexOf('const createInteraction ='), contactDetail.indexOf('return (', contactDetail.indexOf('const createInteraction =')));
    expect(note.indexOf('noteRequest.current = null')).toBeGreaterThan(note.indexOf('await api.createContactNote'));
    expect(note.indexOf('noteRequest.current = null')).toBeLessThan(note.indexOf('} catch (error)'));
    expect(interaction.indexOf('interactionRequest.current = null')).toBeGreaterThan(interaction.indexOf('await api.createContactInteraction'));
    expect(interaction.indexOf('interactionRequest.current = null')).toBeLessThan(interaction.indexOf('} catch (error)'));
  });



});


describe('PCG Chat thread privacy and asynchronous state', () => {
  it('stores each unsent draft under its own conversation ID', () => {
    expect(chatWorkspace).toContain('const [drafts, setDrafts] = useState<Record<string, string>>({})');
    expect(chatWorkspace).toContain('const draft = selectedId ? drafts[selectedId] ?? "" : ""');
    expect(chatWorkspace).toContain('[selectedId]: value');
    expect(chatWorkspace).toContain('[conversationId]: ""');
  });

  it('does not append an in-flight message to a different selected conversation', () => {
    expect(chatWorkspace).toContain('const selectedIdRef = useRef<string | null>(null)');
    expect(chatWorkspace).toContain('if (selectedIdRef.current === conversationId)');
    const sendStart = chatWorkspace.indexOf('const sendMessage = async');
    const sendEnd = chatWorkspace.indexOf('const notifyTyping', sendStart);
    const sendHandler = chatWorkspace.slice(sendStart, sendEnd);
    expect(sendHandler).not.toContain('await refreshConversationList()');
    expect(sendHandler).toContain('if (sent) void refreshConversationList().catch(handleFailure)');
  });

  it('rejects older-page responses after the user has switched conversations', () => {
    expect(chatWorkspace).toContain('if (selectedIdRef.current !== conversationId)');
    expect(chatWorkspace).toContain('prependScrollRef.current = null');
  });
});


describe("PCG Chat standalone communications workspace", () => {
  it("gives Chat a dedicated full-height shell rather than the ordinary page scroll frame", () => {
    expect(workspace).toContain('page === "Chat" ? " is-chat-page" : ""');
    expect(refinementStyles).toContain(".cmi-telegram-shell.is-chat-page");
    expect(refinementStyles).toContain("overflow: hidden !important");
    expect(refinementStyles).toContain("height: 100dvh !important");
  });

  it("keeps inbox controls visible while only the conversation list scrolls", () => {
    expect(chatWorkspace).toContain('className="cmi-chat-inbox-summary"');
    expect(chatWorkspace).toContain('placeholder="Search conversations"');
    expect(chatWorkspace).toContain('className="cmi-chat-filter-row"');
    expect(refinementStyles).toContain(".cmi-chat-conversation-list");
    expect(refinementStyles).toContain("overscroll-behavior: contain");
  });

  it("keeps the message header and composer anchored without a large introduction panel", () => {
    expect(chatWorkspace).toContain('className="cmi-chat-composer"');
    expect(chatWorkspace).toContain('className="cmi-chat-message-scroll"');
    expect(chatWorkspace).not.toContain("cmi-chat-thread-intro");
    expect(chatWorkspace).toContain("No messages yet");
    expect(refinementStyles).toContain(".cmi-chat-thread-header");
    expect(refinementStyles).toContain(".cmi-chat-composer");
  });

  it("gives each opened conversation a clear identity, scope and live connection hierarchy", () => {
    expect(chatWorkspace).toContain('className="cmi-chat-thread-meta"');
    expect(chatWorkspace).toContain('className="cmi-chat-thread-kind"');
    expect(chatWorkspace).toContain('"Group conversation" : "Direct message"');
    expect(chatWorkspace).toContain('"Staff-only"');
    expect(chatWorkspace).toContain('className="cmi-chat-thread-tools"');
    expect(chatWorkspace).toContain('aria-label={"Live connection: " + socketStatus}');
    expect(refinementStyles).toContain(".cmi-chat-thread-meta");
    expect(refinementStyles).toContain(".cmi-chat-thread-tools");
  });

  it("gives the selected mobile thread a full-width messenger layout with a readable composer", () => {
    expect(refinementStyles).toContain(":has(.cmi-chat-workspace.has-selected-thread)");
    expect(refinementStyles).toContain("font-size: 16px");
    expect(refinementStyles).toContain("min-height: 44px");
    expect(refinementStyles).toContain("env(safe-area-inset-bottom)");
  });

  it("supports quick inbox search and does not wait for inbox refresh before releasing send", () => {
    expect(chatWorkspace).toContain('event.key.toLowerCase() === "k"');
    expect(chatWorkspace).toContain('void refreshConversationList().catch(handleFailure)');
    const sendStart = chatWorkspace.indexOf("const sendMessage = async");
    const sendEnd = chatWorkspace.indexOf("const refreshSelectedMessages", sendStart);
    const sendHandler = chatWorkspace.slice(sendStart, sendEnd);
    expect(sendHandler).not.toContain("await refreshConversationList");
  });
});


describe("PCG Chat message chronology and grouping", () => {
  it("separates message days and groups consecutive messages from the same sender", () => {
    expect(chatWorkspace).toContain("function messageDayLabel(value: string)");
    expect(chatWorkspace).toContain('className="cmi-chat-day-divider"');
    expect(chatWorkspace).toContain('grouped ? " is-grouped" : ""');
    expect(chatWorkspace).toContain("5 * 60 * 1000");
  });

  it("keeps the inbox count explicit about unread conversations", () => {
    expect(chatWorkspace).toContain("unread chats");
  });
});


describe("PCG Chat focus mode and page-title hierarchy", () => {
  it("shows the top-level page title only on Overview and gives Chat a dedicated shell state", () => {
    expect(workspace).toContain('(page === "Chat" ? " is-chat-page" : "")');
    expect(workspace).toContain('(page === "Overview" ? " is-overview-page" : "")');
    expect(workspace).toContain('{page === "Overview" && (');
    expect(workspace).toContain('<h1>Overview</h1>');
    expect(workspace).not.toContain('<h1>{page === "Chat" ? "Messages"');
  });

  it("removes the global top bar while Chat is open and promotes the thread header", () => {
    expect(refinementStyles).toContain(".cmi-telegram-shell.is-chat-page .cmi-topbar");
    expect(refinementStyles).toContain(".cmi-telegram-shell.is-chat-page .cmi-chat-thread-header");
    expect(refinementStyles).toContain("grid-template-rows: minmax(0, 1fr) !important");
  });

  it("opens selected mobile conversations edge-to-edge without the global bottom navigation", () => {
    expect(refinementStyles).toContain(":has(.cmi-chat-workspace.has-selected-thread) .cmi-content");
    expect(refinementStyles).toContain(":has(.cmi-chat-workspace.has-selected-thread) .cmi-mobile-nav");
    expect(refinementStyles).toContain("padding: 0 !important");
    expect(refinementStyles).toContain("max(14px, env(safe-area-inset-bottom))");
    expect(chatWorkspace).toContain('aria-label="Back to conversations"');
  });
});


describe('PCG Chat Kente wallpaper and emoji composer', () => {
  it("keeps the chat's shared light and dark Kente SVG wallpaper independent of the login page", () => {
    expect(staffLoginStyles).not.toContain("pcg-ghana-kente");
    expect(refinementStyles).toContain('url("/patterns/pcg-ghana-kente.svg?v=1")');
    expect(refinementStyles).toContain('url("/patterns/pcg-ghana-kente-dark.svg?v=1")');
    expect(refinementStyles).toContain('background-color: var(--chat-canvas)');
    expect(refinementStyles).toContain('--chat-wallpaper-overlay');
    expect(refinementStyles).toContain('background-size: 100% 100%, 240px 240px');
    expect(refinementStyles).toContain('@media (forced-colors: active)');
  });

  it('inserts emoji at the caret and replaces selected draft text without exceeding the message limit', () => {
    expect(insertEmojiAtSelection('Hello world', '👋', 6, 6)).toEqual({
      value: 'Hello 👋world',
      cursor: 8,
    });
    expect(insertEmojiAtSelection('Hello world', '🙏', 6, 11)).toEqual({
      value: 'Hello 🙏',
      cursor: 8,
    });
    expect(insertEmojiAtSelection('1234', '🎉', 4, 4, 4)).toBeNull();
  });

  it('provides a keyboard-accessible emoji picker with ministry-appropriate choices', () => {
    expect(chatWorkspace).toContain('CHAT_EMOJI_OPTIONS');
    expect(chatWorkspace).toContain('aria-label="Insert emoji"');
    expect(chatWorkspace).toContain('aria-label="Choose an emoji"');
    expect(chatWorkspace).toContain('aria-expanded={emojiPickerOpen}');
    expect(chatWorkspace).toContain('insertEmojiAtSelection(draft, emoji, start, end, 4000)');
    for (const emoji of ['🙏', '❤️', '🙌', '🤝', '🎉', '📖', '🕊️', '⛪']) {
      expect(chatWorkspace).toContain(emoji);
    }
  });
});


describe('PCG Chat interaction experience', () => {
  it('connects message-management features to the Chat workspace', () => {
    for (const feature of [
      'toggleChatReaction', 'listChatPins', 'pinChatMessage', 'unpinChatMessage',
      'listSavedChatMessages', 'saveChatMessage', 'unsaveChatMessage',
      'editChatMessage', 'deleteChatMessage', 'forwardChatMessage',
    ]) expect(apiClient).toContain(feature);
    for (const control of [
      'cmi-chat-message-actions', 'cmi-chat-reaction-chip', 'cmi-chat-inspector',
      'cmi-chat-reply-composer', 'cmi-chat-message-menu', 'Pinned messages',
      'Saved messages', 'Forward message',
    ]) expect(chatWorkspace).toContain(control);
  });

  it('keeps reply metadata on normal sends and restricts edit/delete controls to the author', () => {
    expect(chatWorkspace).toContain('replyTarget?.id ?? null');
    expect(chatWorkspace).toContain('ownMessage && <button');
    expect(chatWorkspace).toContain('api.editChatMessage');
    expect(chatWorkspace).toContain('api.deleteChatMessage');
  });
});


describe("PCG Chat staff-first landing experience", () => {
  it("opens on the staff directory without automatically selecting a prior conversation", () => {
    const conversations = [{ id: "chat-old" }, { id: "chat-new" }];
    expect(resolveChatSelection(undefined, null, conversations)).toBeNull();
    expect(resolveChatSelection(undefined, "chat-old", conversations)).toBe("chat-old");
    expect(resolveChatSelection(undefined, "chat-revoked", conversations)).toBeNull();
    expect(resolveChatSelection("chat-new", null, conversations)).toBe("chat-new");
  });

  it("makes Staff the default navigation tab and keeps existing conversations in a separate tab", () => {
    expect(chatWorkspace).toContain('useState<SidebarMode>("staff")');
    expect(chatWorkspace).toContain('aria-label="Chat navigation"');
    expect(chatWorkspace).toContain('aria-selected={sidebarMode === "staff"}');
    expect(chatWorkspace).toContain('aria-selected={sidebarMode === "chats"}');
    expect(chatWorkspace).toContain('className="cmi-chat-staff-list"');
    expect(chatWorkspace).toContain('className="cmi-chat-conversation-list"');
    expect(chatWorkspace).toContain('openDirectConversation(person.id)');
    expect(refinementStyles).toContain(".cmi-chat-sidebar-tabs");
    expect(refinementStyles).toContain(".cmi-chat-staff-person");
  });

  it("returns to the Staff directory after closing a selected conversation", () => {
    expect(chatWorkspace).toContain('onClick={() => setSelectedId(null)}');
    expect(chatWorkspace).toContain('setSidebarMode("staff")');
    expect(chatWorkspace).toContain('setSelectedId((current) => resolveChatSelection(undefined, current, conversationResult.value.data))');
  });
});


describe("staff workspace refresh reliability", () => {
  it("updates successful sections even when an unrelated read fails", () => {
    expect(workspace).toContain("Promise.allSettled(requests)");
    expect(workspace).toContain("The sections that loaded have been updated");
    expect(workspace).toContain("const failedReads = settled.filter");
    expect(workspace).toContain("The role change was saved, but one or more related lists could not update.");
    expect(workspace).toContain("The decision was saved, but one or more approval lists could not update.");
    expect(workspace).not.toContain("Use Refresh workspace before taking another action.");
  });

  it("keeps an action failure visible after refreshing server state", () => {
    expect(workspace).toMatch(/await refresh\(\);\s*handleActionError\(error\);/);
  });
});

describe("PCG Chat chronology and contextual message actions", () => {
  it("keeps initial, sent and live messages in authoritative sequence order", () => {
    const ordered = sortChatMessagesChronologically([
      { id: "third", sequence: 3, created_at: "2026-12-13T10:00:02.000Z" },
      { id: "first", sequence: 1, created_at: "2026-12-13T10:00:00.000Z" },
      { id: "second", sequence: 2, created_at: "2026-12-13T10:00:01.000Z" },
    ]);
    expect(ordered.map((message) => message.id)).toEqual(["first", "second", "third"]);
    expect(chatWorkspace).toContain("sortChatMessagesChronologically(result.data)");
    expect(chatWorkspace).toContain("sortChatMessagesChronologically([...current, incoming])");
  });

  it("shows received-message actions only after a long press", () => {
    expect(chatWorkspace).toContain("beginMessageLongPress");
    expect(chatWorkspace).toContain("onPointerDown");
    expect(chatWorkspace).toContain("activeMessageActionId === message.id");
    expect(refinementStyles).toContain(".cmi-chat-message-row.has-message-actions .cmi-chat-message-actions");
    expect(refinementStyles).not.toContain(".cmi-chat-message-row:hover .cmi-chat-message-actions");
    expect(refinementStyles).not.toContain(".cmi-chat-message-actions { opacity: 1; transform: none; position: static;");
  });
});


describe('phone-first notification and first-login team placement safeguards', () => {
  it('keeps first-login staff out of manual team membership options', () => {
    expect(teamWorkspace).toContain('member.must_change_password === false');
    expect(teamWorkspace).toContain('awaitingFirstLoginStaff');
    expect(teamWorkspace).toContain('team-placement request for approval');
  });

  it('keeps notification inboxes and live alerts compact and inside phone safe areas', () => {
    expect(appEntry).toContain('import "./mobile-first-final.css"');
    expect(mobileFirstStyles).toContain('.cmi-notification-panel');
    expect(mobileFirstStyles).toContain('env(safe-area-inset-bottom)');
    expect(mobileFirstStyles).toContain('.cmi-live-notification');
    expect(mobileFirstStyles).toContain('@media (max-width: 360px)');
    expect(mobileFirstStyles).toContain('min-height: 44px');
  });
});

it("keeps the phone notification inbox a compact, scrollable dropdown", () => {
  const notificationStyles = readFileSync(
    new URL("../mobile-notification-dropdown.css", import.meta.url),
    "utf8",
  );
  expect(appEntry).toContain('import "./mobile-notification-dropdown.css"');
  expect(notificationStyles).toContain("bottom: auto !important");
  expect(notificationStyles).toContain("max-height: min(52dvh, 420px) !important");
  expect(notificationStyles).toContain("width: min(380px, calc(100vw - 24px)) !important");
  expect(notificationStyles).toContain("overflow-y: auto !important");
  expect(notificationStyles).toContain("min-height: 44px !important");
});


describe("PCG chat weak-network history retention", () => {
  const chatWorkspace = readFileSync(new URL("./ChatWorkspace.tsx", import.meta.url), "utf8");

  it("keeps a per-conversation in-memory copy of loaded messages", () => {
    expect(chatWorkspace).toContain("const messageCacheRef = useRef(new Map<string, ChatMessageRecord[]>());");
    expect(chatWorkspace).toContain("messageCacheRef.current.set(selectedId, messages);");
    expect(chatWorkspace).toContain("setMessages(messageCacheRef.current.get(selectedId) ?? []);");
  });

  it("does not clear visible message history while a refresh is in progress", () => {
    expect(chatWorkspace).toContain("messagesLoading && messages.length === 0");
    expect(chatWorkspace).toContain("Messages are temporarily unavailable");
    expect(chatWorkspace).toContain("Your conversation has not been cleared");
  });

  it("loads the message history independently of optional pins and saved-message requests", () => {
    expect(chatWorkspace).toContain("Promise.allSettled([");
    expect(chatWorkspace).toContain("if (messageResult.status !== \"fulfilled\") throw messageResult.reason;");
    expect(chatWorkspace).toContain("if (pinResult.status === \"fulfilled\") setPinnedMessages");
    expect(chatWorkspace).toContain("if (savedResult.status === \"fulfilled\") setSavedMessages");
  });

  it("does not mistake a failed staff-directory request for an empty chat inbox", () => {
    expect(chatWorkspace).toContain("Promise.allSettled([api.listChatConversations(branchId), api.listChatPeople(branchId)])");
    expect(chatWorkspace).toContain("if (peopleResult.status === \"fulfilled\") setPeople");
    expect(chatWorkspace).toContain("conversationsLoadFailed ? \"Conversations temporarily unavailable\"");
    expect(chatWorkspace).toContain("This does not mean your conversations or unread messages were deleted.");
    expect(chatWorkspace).toContain("setConversationsLoadFailed(true)");
  });
});
