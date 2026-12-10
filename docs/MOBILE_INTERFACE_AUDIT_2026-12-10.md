# PCG Missions Mobile Interface Audit — 10 December 2026

## Status

**Source audit completed; responsive corrections and expanded automated checks prepared in a dependent change set.** The current branch is based on `fix/followup-task-card-responsive-actions` (PR #360), not directly on `main`. It must be integrated after PR #360 so the original Follow-up action fix is retained.

This is a source-and-browser-test audit, not a claim that every physical handset has been tested. The automated browser run must pass before merge. Real iOS Safari and Android Chrome checks remain a separate final acceptance step.

## Scope reviewed

The audit examined the staff shell and its responsive stylesheet cascade, including the top bar, desktop sidebar, phone bottom navigation and More sheet; Overview; Contacts and the contact-detail sheet; Follow-up tasks and handoff controls; Events, assignments, attendance and closeout; Teams and membership administration; Prayer; Staff and access requests; notifications; SMS sandbox/live workspaces; PWA installation help; staff sign-in; and the public visitor site, mobile menu and visitor detail dialog.

The stylesheet review covered `production.css` and the source-level style layers imported by `web/src/main.tsx`, including `frontend-system.css`, `workspace-layout-polish.css`, `mobile-workspace-stability.css`, `mobile-navigation-restoration.css`, `mobile-usability-final.css`, `mobile-overview-metrics.css`, `mobile-more-menu-polish.css`, `dark-mode-black.css`, `dark-mode-contrast-mobile-final.css`, the sidebar styles, login styles, and the public/PWA component styles.

## Confirmed defects and corrections

### MOB-01 — Event and operational action rows did not have a bounded phone layout

**Severity: High — action visibility and usability.**

The shared mobile task-row rules used a wrapping flex row with a 48px left indent for status/actions. Event cards can expose multiple independent actions (Assignments, Attendance, Closeout, Publish, Edit and Delete), while assignment-history rows can expose Revoke. Their layout did not own a dedicated action group or a stable card grid. The event card also used a copy basis tied to the icon width, while the shared operations copy retained a 240px minimum in a later stylesheet layer. At compact widths this made card height, button wrapping and available copy width dependent on the cascade and content length.

**Correction:** Event-card actions are now grouped in a labelled action region. Operations-list rows use a two-column card grid on mobile, long notes wrap, status is placed in its own row, and action buttons wrap inside the card with a 44px minimum target. Direct action buttons in assignment rows are also bounded by the same phone layout.

Affected source: `web/src/components/OperationsWorkspace.tsx`, `web/src/components/EventAssignmentsPanel.tsx`, `web/src/components/EventAttendancePanel.tsx`, `web/src/components/EventCloseoutPanel.tsx`, `web/src/mobile-workspace-stability.css`.

### MOB-02 — Team membership actions could occupy an implicit 34px grid column

**Severity: High — action readability and reachability.**

Team membership rows had three explicit grid columns: avatar, copy and a trailing column. When a Leader badge occupied the third column, the following action group auto-placed into the first column of a new implicit row. That column is only as wide as the avatar track. The Set member/Make leader and Remove controls could therefore wrap into a very narrow space instead of sitting beneath the member information. The confirmation controls were full-row, but the preceding action group was not.

**Correction:** At phone/tablet widths the member row now uses named grid areas: avatar and copy first, optional role badge below, full-width actions below that, and the confirmation row last. Text actions and confirmation buttons receive touch-sized targets. Team metrics now use a bounded two-column grid rather than an unwrapped flex row.

Affected source: `web/src/components/TeamAdministrationWorkspace.tsx`, `web/src/mobile-workspace-stability.css`.

### MOB-03 — The mobile navigation source contained a dead drawer and conflicting layouts

**Severity: Medium — maintainability and regression risk.**

The actual phone interface is a fixed bottom navigation rail with a More sheet. However, the source still held unused `mobileSidebarOpen` state, a focus-trap effect, drawer dialog attributes, a scrim and callbacks that only set the state to false. No path set it to true. The mobile stylesheet also contained a sequence that hid the bottom rail and styled an off-canvas drawer, followed by a later sequence that hid the drawer and restored the bottom rail. This made the result dependent on import order and left the source describing two different phone navigation patterns. A shell test still described the drawer as the mobile experience.

**Correction:** The unreachable drawer state, focus-trap effect, dialog/scrim markup and contradictory intermediate drawer stylesheet block have been removed. The test now describes the implemented bottom rail and More sheet. Desktop sidebar collapsing remains intact.

Affected source: `web/src/components/StaffWorkspace.tsx`, `web/src/mobile-workspace-stability.css`, `web/src/components/StaffWorkspace.shell.test.mjs`.

### MOB-04 — More navigation used an ID reference to a conditionally absent element

**Severity: Medium — accessibility semantics.**

The More button exposed `aria-controls="cmi-mobile-more-list"`, but the target element was not mounted while the sheet was closed. That left the control reference pointing to a missing element in the closed state.

**Correction:** The More sheet now remains in the DOM and uses the native `hidden` state while closed. Its visibility rule explicitly preserves the hidden state, so it does not take up layout space or expose its controls to keyboard navigation.

Affected source: `web/src/components/StaffWorkspace.tsx`, `web/src/mobile-more-menu-polish.css`.

### MOB-05 — The top bar could compress branding and actions at 320–380px

**Severity: Medium — visual hierarchy and control spacing.**

The mobile header placed the brand and the right-side controls (notifications, Install app and theme toggle) in the same top grid row. That leaves little width for the brand text on the narrowest phones, especially when the install label is visible.

**Correction:** At widths up to 380px the header now stacks brand, actions and page title into separate rows. Header theme/icon controls are brought to 44px, and the install trigger is no longer reduced to a 38px height on small screens.

Affected source: `web/src/components/PwaInstallButton.css`, `web/src/mobile-workspace-stability.css`.

### MOB-06 — Fixed public controls and the install sheet did not fully account for mobile safe areas

**Severity: Medium — reachability in installed/mobile browser contexts.**

The visitor back-to-top control used fixed 20px right/bottom offsets, without accounting for iOS safe-area insets. The public detail dialog relied on a `vh` maximum height, and the PWA installation sheet used an 80vh cap and fixed 20px backdrop padding. On devices with dynamic browser chrome or a bottom home-indicator area, those constraints could place controls too close to system UI or leave less useful scrolling space.

**Correction:** The visitor floating control now offsets itself by the safe-area inset; the public dialog uses a dynamic viewport-height cap with top/bottom safe-area clearance; the PWA help sheet uses a bounded `dvh` height, safe-area padding and contained scrolling.

Affected source: `web/src/components/PublicVisitorSite.css`, `web/src/components/PwaInstallButton.css`.

### MOB-07 — Several mobile icon actions were below the 44px touch target used elsewhere

**Severity: Medium — touch accessibility.**

The source set the install trigger to 38px on phones, the visitor menu to 40px, the notification-heading action to 38px and the contact-detail close control to 38px. These sat below the 44px target used by other mobile controls.

**Correction:** The mobile install trigger/close control, public menu button, workspace theme control, notification panel actions and contact-detail close control now receive 44px dimensions/minimums. Follow-up, operations and team action buttons are also constrained to 44px minimum height.

Affected source: `web/src/components/PwaInstallButton.css`, `web/src/components/PublicVisitorSite.css`, `web/src/mobile-workspace-stability.css`.

### MOB-08 — The previous browser overflow check could miss clipped descendants

**Severity: High — test coverage gap.**

The existing authenticated browser acceptance checked only 414×896 for the staff workspace and the public site, then 1440×900. It relied mainly on `document.documentElement.scrollWidth > window.innerWidth`. The mobile shell intentionally clips/hides horizontal overflow at the root, so that check alone can pass while an individual card or button still renders beyond its containing surface or viewport.

**Correction:** The browser acceptance now checks 320, 360, 375, 390 and 414px widths. It audits the bounding boxes of visible interactive elements and key card/overlay surfaces, in addition to document width. The new checks cover the More sheet, the PWA installation help, the notification panel, public mobile navigation, and every workspace destination the temporary acceptance account is authorised to open.

Affected source: `cloudflare/scripts/run_browser_acceptance.mjs`.

## Surfaces that were reviewed and are not declared defective from source inspection alone

- The staff login has phone-specific layout rules, single-column form composition and touch-sized primary controls.
- Contact detail uses a bottom-sheet treatment on narrow screens, a separately scrolling body and responsive field presentation.
- Contact tables are intentionally horizontally scrollable within their own wrappers; that is not treated as document-level overflow.
- Overview metrics have a separate compact grid and text-wrapping rules.
- SMS live search/actions and SMS history have mobile stacking rules.
- Public visitor content sections and the mobile navigation menu have dedicated responsive styles.

These areas still need browser/device observations with realistic content and interaction states before being certified defect-free. A source rule is evidence of intended behavior, not proof that every content combination renders perfectly.

## Automated validation added

The browser acceptance is expanded to:
- Use phone widths of 320, 360, 375, 390 and 414 CSS pixels.
- Check for visible controls and key surfaces whose rendered rectangles escape the viewport, not just document scroll width.
- Open and check the More sheet, PWA installation help and notification panel at the smallest width.
- Navigate through primary and More destinations available to the acceptance account and repeat the layout check on each.
- Exercise the public visitor menu at the same phone widths.
- Retain desktop-width overflow verification and existing theme/session checks.

The frontend shell tests now cover operations action grouping, team member grid areas, 44px target rules and the implemented bottom-navigation pattern. The PWA install test covers safe-area and dynamic-viewport rules.

## Remaining acceptance limits

1. The five-width browser matrix runs in Chromium; it is not a substitute for Safari/WebKit on a physical iPhone or Chrome on a physical Android device.
2. Physical-device verification is still needed for portrait/landscape rotation, browser address-bar expansion/collapse, keyboard-open form states, text zoom, installed-PWA safe-area behavior and touch/scroll gestures.
3. Tables intentionally scroll horizontally inside their own containers. Their swipe behavior and focus/keyboard access should be checked on touch hardware.
4. The contact-detail sheet and all notification, password-reset, staff-management and event confirmation states still warrant targeted device screenshots with representative long names/notes and multiple actions.
5. The final release decision depends on the PR checks, including authenticated local API/browser acceptance. A successful Pages preview alone is not proof of production deployment.

## Release note

This audit branch is stacked on PR #360, which contains the original Follow-up task-card correction. Merge/deploy must wait for PR #360 and this audit change set to pass their required checks. No production change is claimed by this document.
