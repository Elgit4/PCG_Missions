# PCG Missions Unified Dark-Mode Colour System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the approved unified dark palette across PCG Missions while preserving the current light theme, theme preference behaviour, responsive layouts and all application workflows.

## Execution status — 2026-12-02

- **Tasks 1–3:** implementation and regression coverage complete; frontend typecheck, lint, unit tests, production build and Python visual-polish checks pass.
- **Task 4:** browser harness now seeds and verifies the saved theme, checks staff/public light and dark behaviour, blue action foregrounds, navigation and responsive overflow. Full isolated-D1 browser execution and screenshot artifacts remain outstanding.
- **Task 5:** PR [#259](https://github.com/Elgit4/PCG_Missions/pull/259) is ready for review. It is not merged. Cloudflare Pages preview is still queued; no production deployment has been made.

**Architecture:** Keep the existing React theme provider and final-loaded dark stylesheet as the single theme system. Add a tiny pre-paint theme bootstrap so the saved or system theme is applied before CSS renders, map legacy component variables to semantic root tokens, remove conflicting dark-only palettes and broad substring selectors, and make the public visitor site consume the same tokens.

**Tech Stack:** React 19, TypeScript, Vite 6, CSS, Vitest, Node.js tests, existing Playwright browser-acceptance runner and Cloudflare Pages CI. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-02-unified-dark-mode-colour-system-design.md`

## Global Constraints

- Keep the page canvas `#000000` and elevated surfaces `#121212`.
- Use `#3B82F6` as the sole interactive brand colour.
- Use `#EF4444` only for urgent, error, destructive, validation-failure and danger contexts.
- Use `#F8FAFC` for primary text and `rgba(248, 250, 252, 0.65)` for secondary text.
- Use `rgba(255, 255, 255, 0.12)` for borders and dividers.
- Primary blue buttons use `#000000` foreground text/icons, not white.
- Keep semantic green for success and amber for warning; do not use them as brand/action colours.
- Preserve the existing light appearance and current `pcg-missions-theme` local-storage preference semantics.
- Preserve all API contracts, authentication, authorization, permissions, data scope, public-registration gates, notification gates and existing business workflows.
- Do not add runtime dependencies, alter Cloudflare services or change database data/schema.
- Keep existing mobile navigation, sign-out placement, layout dimensions and logo assets unchanged unless a colour-only correction is required.

## Review Focus

- **First-paint theme flash:** saved dark/light preference and system fallback must be applied before application CSS paints; cover in Task 1 with tests for saved dark, saved light, system dark/light and storage unavailable.
- **Blue-button foreground contrast:** normal-size action text and icons must meet 4.5:1; cover in Task 2 by asserting black foreground on primary blue and checking computed contrast.
- **Public-site colour leakage:** visitor CTAs, current navigation, hover and focus must not use crimson as brand styling; cover in Task 3 with selector/variable contracts and browser checks.
- **Broad CSS selector collateral:** an element whose class happens to contain words like `card`, `menu` or `row` must not be recoloured accidentally; cover in Task 2 by rejecting class-substring palette selectors and auditing explicit selectors.
- **Mobile and overlay consistency:** mobile navigation, drawers, dialogs, inputs, tables and sticky bars must inherit the same tokens without layout regressions; cover in Task 4 with mobile/desktop browser checks.

## File Structure

| File | Responsibility |
|---|---|
| `web/index.html` | Apply saved/system theme and initial browser theme metadata before module CSS loads |
| `web/src/lib/theme.tsx` | Keep one React theme state source, storage key and runtime metadata updates |
| `web/src/dark-mode-black.css` | Canonical dark tokens, legacy-token mappings and explicit shared component states |
| `web/src/frontend-system.css` | Remove its competing dark token/palette block; retain light styling and shared layout rules |
| `web/production.css` | Replace conflicting dark-only literals with semantic tokens while preserving its light-mode rules |
| `web/src/workspace-layout-polish.css` | Remove dark navy gradients/selected surfaces; use the approved shared palette |
| `web/src/sidebar-redesign.css` | Audit and correct any dark-only tinted/gradient navigation surfaces |
| `web/src/login-simplification.css` | Audit dark-only shadows/focus treatments; keep login layout unchanged |
| `web/src/components/PublicVisitorSite.css` | Map public visitor dark variables to root tokens and correct public interactive/semantic uses |
| `web/src/lib/theme-bootstrap.test.mjs` | Verify pre-paint script behaviour and order |
| `web/src/lib/dark-mode-system.test.mjs` | Verify exact palette, aliases, contrast and absence of conflicting dark styles |
| `web/src/frontend-system.test.mjs` | Replace obsolete dark palette assertions with the new single-source token contract |
| `web/src/lib/visual-system-regression.test.mjs` | Keep light-mode contrast tests; assert approved dark-mode roles and contrast |
| `cloudflare/scripts/run_browser_acceptance.mjs` | Check rendered theme tokens and controls in the existing isolated browser acceptance flow |

Only modify other CSS files from the existing stylesheet chain when the audit identifies a specific dark-mode conflict. Do not broadly reformat unrelated stylesheet content.

---

### Task 1: Apply the selected theme before first paint

**Files:**
- Modify: `web/index.html`
- Modify if needed: `web/src/lib/theme.tsx`
- Create: `web/src/lib/theme-bootstrap.test.mjs`
- Test: `web/src/lib/theme.test.ts`

**Interfaces:**
- Keep `Theme = "light" | "dark"`.
- Keep local-storage key `pcg-missions-theme`.
- Keep `resolveTheme(saved: string | null, system: Theme): Theme` as the shared preference rule.
- The HTML bootstrap reads the same key, accepts only `light` or `dark`, otherwise follows `prefers-color-scheme`, and falls back to light if browser preference APIs/storage are unavailable.

- [x] **Step 1: Add failing bootstrap tests** named `appliesSavedDarkThemeBeforeTheApplicationModuleLoads`, `appliesSavedLightThemeBeforeTheApplicationModuleLoads`, `followsSystemThemeWhenNoPreferenceIsSaved`, `fallsBackSafelyWhenLocalStorageIsUnavailable`, and `setsInitialThemeColorMetadata`. Extract and execute the marked inline bootstrap script in a Node VM with controlled storage, media-query and document stubs.
- [x] **Step 2: Run the focused test** with `npm test -- src/lib/theme-bootstrap.test.mjs`. Confirm the current HTML has no bootstrap script and the tests fail.
- [x] **Step 3: Add the minimal inline bootstrap** in the document head before the module entry is requested. Set `document.documentElement.dataset.theme`, `style.colorScheme`, `meta[name="theme-color"]`, and `meta[name="color-scheme"]` immediately. Do not add a second persisted preference or change the storage key.
- [x] **Step 4: Keep the React provider consistent** with the same saved/system resolution and runtime metadata. Avoid changing the toggle's accessible label, `aria-pressed` state or persistence behaviour.
- [x] **Step 5: Run** `npm test -- src/lib/theme-bootstrap.test.mjs src/lib/theme.test.ts`. Expected: all saved/system/storage-failure cases pass without a hydration mismatch.
- [x] **Step 6: Commit** as `fix: apply saved theme before first paint`.

### Task 2: Consolidate dark tokens and remove conflicting staff palettes

**Files:**
- Modify: `web/src/dark-mode-black.css`
- Modify: `web/src/frontend-system.css`
- Modify: `web/production.css`
- Modify: `web/src/workspace-layout-polish.css`
- Modify when the audit finds dark-only conflicts: `web/src/sidebar-redesign.css`, `web/src/login-simplification.css`, `web/src/production-polish.css`, `web/src/mobile-navigation-restoration.css`, `web/src/mobile-usability-final.css`, `web/src/mobile-workspace-stability.css`
- Create: `web/src/lib/dark-mode-system.test.mjs`
- Update: `web/src/frontend-system.test.mjs`, `web/src/lib/visual-system-regression.test.mjs`

**Interfaces:**
- `dark-mode-black.css` is the single authoritative dark token layer and remains loaded last from `main.tsx`.
- Required roles: `--cmi-page`, `--cmi-surface`, `--cmi-text`, `--cmi-muted`, `--cmi-border`, `--cmi-primary`, `--cmi-primary-soft`, `--cmi-danger`, `--cmi-danger-soft`, `--cmi-success`, `--cmi-warning`, and `--cmi-focus-color`.
- Preserve compatibility aliases only where source references require them; every alias maps to a semantic role, never to a separate palette.

- [x] **Step 1: Write failing token-contract tests** in `dark-mode-system.test.mjs`: `definesTheApprovedDarkPalette`, `mapsLegacyAliasesToApprovedRoles`, `keepsBlueActionsReadableOnBothDarkSurfaces`, `usesBlackForegroundForPrimaryBlueButtons`, `reservesCrimsonForDangerAndUrgency`, `usesOnlyBlackAndCharcoalNeutralSurfaces`, and `doesNotUseClassSubstringSelectorsForDarkSurfaces`.
- [x] **Step 2: Run** `npm test -- src/lib/dark-mode-system.test.mjs`. Confirm failures against current aliases, `#191919` hover surfaces, white-on-blue buttons, old navy values and the `[class*="…"]` selectors.
- [x] **Step 3: Set the canonical tokens** in `dark-mode-black.css` to the exact values in the spec. Map legacy CMI, login and older generic variables to those roles. Retire unused aliases only after checking all references in the stylesheet chain.
- [x] **Step 4: Remove the duplicate dark token block** from `frontend-system.css`. Retain its light-mode tokens, layout and focus behaviour. Change dark-only component rules to consume canonical tokens rather than declaring another palette.
- [x] **Step 5: Audit the 259 existing dark selectors in `production.css`** and migrate conflicting dark declarations to semantic tokens. Preserve light-mode declarations and component-specific status meaning. Do not perform a wholesale stylesheet rewrite.
- [x] **Step 6: Replace broad class-substring selectors** in `dark-mode-black.css` with explicit selectors for the audited PCG component classes. A class name that happens to contain `card`, `menu`, `row`, `header` or `section` must not automatically receive a surface, border or text override.
- [x] **Step 7: Correct staff primary actions and states.** `.cmi-button-primary` and `.staff-login-submit` use blue fill with black foreground; focus uses a visible blue outline; active navigation uses blue; semantic danger actions use red (with black foreground on red fills); success/warning retain their status colours. Charts use blue for the primary series and semantic colours only for genuinely semantic series, with labels/markers so meaning is not colour-only. Remove dark navy login gradients and the third neutral hover surface.
- [x] **Step 8: Update existing static tests** so `frontend-system.test.mjs` and `visual-system-regression.test.mjs` validate the new canonical dark layer instead of obsolete navy/gold values. Keep their light-mode contrast assertions unchanged.
- [x] **Step 9: Run** `npm test -- src/lib/dark-mode-system.test.mjs src/frontend-system.test.mjs src/lib/visual-system-regression.test.mjs`. Expected: all approved token/contrast/selector contracts pass and all existing light-mode checks remain green.
- [x] **Step 10: Commit** as `style: consolidate staff dark theme tokens`.

### Task 3: Bring the public visitor website into the shared dark system

**Files:**
- Modify: `web/src/components/PublicVisitorSite.css`
- Test: `web/src/lib/dark-mode-system.test.mjs`
- Modify only if required: `web/src/components/PublicVisitorSite.tsx`

**Interfaces:**
- Keep the existing public visitor site routes, content, links, event presentation and registration/interaction behaviour unchanged.
- Keep the existing light-mode `--visitor-*` values unchanged.
- In dark mode, public variables reference the shared `--cmi-*` roles; no second independent dark palette is permitted.

- [x] **Step 1: Add failing visitor-theme tests** named `visitorSiteMapsDarkVariablesToSharedTokens`, `visitorPrimaryActionsUseBlueWithBlackForeground`, and `visitorNavigationAndFocusDoNotUseCrimsonAsBrand`.
- [x] **Step 2: Run the focused visitor tests** and confirm the current navy, light-blue and crimson CTA styles violate the new contract.
- [x] **Step 3: Replace the visitor dark variable block** with mappings: page to `--cmi-page`, surfaces to `--cmi-surface`, text to `--cmi-text`/`--cmi-muted`, line to `--cmi-border`, brand/link to `--cmi-primary`, and danger to `--cmi-danger`.
- [x] **Step 4: Reclassify public-site red decoration and interaction.** Header CTA, primary CTA, current navigation, hover, focus, ordinary metadata icons and the live-status presentation use the shared blue/neutral treatment. Keep crimson only for genuine danger/urgent/error meaning. Blue-filled primary actions use black foreground text/icons.
- [x] **Step 5: Keep the public site's light theme byte-for-byte unchanged** where practical; do not alter copy, routes, registration behaviour, event data or layout.
- [x] **Step 6: Run** `npm test -- src/lib/dark-mode-system.test.mjs src/frontend-system.test.mjs`. Expected: visitor dark tokens and interaction rules pass; existing public light identity assertions still pass.
- [x] **Step 7: Commit** as `style: unify public visitor dark theme`.

### Task 4: Verify the rendered system across themes, modules and breakpoints

**Files:**
- Modify: `cloudflare/scripts/run_browser_acceptance.mjs`
- Modify only if needed: `web/src/lib/theme-bootstrap.test.mjs`, `web/src/lib/dark-mode-system.test.mjs`
- Verify: all CSS and test files above

**Interfaces:**
- Reuse the existing browser-acceptance flow and its temporary browser credentials and isolated D1 database.
- Browser acceptance must never point its test mutations at production D1.
- Verify the existing `/visit` route as well as the staff sign-in/workspace route.

- [x] **Step 1: Add failing browser assertions** for root theme selection and computed `--cmi-page`, `--cmi-surface`, `--cmi-primary`, `--cmi-danger`, button foreground and text contrast in both dark and light modes.
- [x] **Step 2: Seed dark preference** in the browser context before first navigation and verify the document already has `data-theme="dark"` at DOM content load. Verify the page has no horizontal overflow at mobile and desktop widths.
- [ ] **Step 3: Verify the dark staff sign-in/workspace** at 414 px and 1440 px. Check primary action foreground, focus-visible outline, mobile navigation surface, table/form surfaces and theme toggle accessible label/state.
- [x] **Step 4: Verify theme switching** to light and back to dark, checking the document theme, computed surface tokens and runtime meta theme colour after each toggle.
- [ ] **Step 5: Open `/visit` in the same isolated browser test** and check the public page, header CTA, primary event/visitor action, current navigation, card surfaces and contrast in both modes. Capture dark/light screenshots for sign-in, authenticated Overview and `/visit` at 414 px and 1440 px; retain them as CI artifacts for side-by-side regression review.
- [x] **Step 6: Run all web checks** from `web/`: `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. Confirm the unchanged PWA manifest fallback remains static while the runtime theme-colour meta tag follows the actual selected theme.
- [x] **Step 7: Run the existing Python visual-polish checks** from the repository root: `python -m unittest cloudflare.tests.test_web_visual_polish`.
- [ ] **Step 8: Run the existing Cloudflare browser acceptance workflow** against its isolated temporary D1 environment. Expected: dark/light theme assertions, sign-in, session refresh, mobile/desktop layout and sign-out all pass; no page errors.
- [x] **Step 9: Commit** as `test: verify unified theme across public and staff views`.

### Task 5: Review, merge and verify the production Pages release

**Files:**
- Review the final diff and generated build artefacts; no application file is changed solely for this task unless a review finding requires a focused fix.

- [x] **Step 1: Review the entire branch diff** against the approved spec. Reject any unrelated layout, copy, API, database, role, notification or auth changes.
- [x] **Step 2: Run the full repository CI checks** and confirm all required workflows pass. The existing Vite bundle-size warning is non-blocking unless it becomes a build failure; do not hide or suppress new errors.
- [x] **Step 3: Open a pull request** to `main` with the design spec and plan linked, listing tests, contrast results, changed stylesheet layers and any remaining limitation.
- [ ] **Step 4: Merge only after required checks pass.** Do not bypass branch protection or mark an incomplete visual audit as passed.
- [ ] **Step 5: Verify the Cloudflare Pages deployment** for the exact merged commit. Confirm Pages build/deploy success and that the deployed version URL serves the current release.
- [ ] **Step 6: Perform a production smoke check** for sign-in page, staff workspace shell, public `/visit` route, dark/light toggle, desktop/mobile layouts and browser console errors. Do not modify production D1 or enable any external notification channel.
- [ ] **Step 7: Report the exact merge commit and Pages deployment ID/URL**, test results and any issue that could not be verified.

## Final acceptance gate

The work is complete only when every criterion below is evidenced by tests or rendered browser verification:

1. Dark mode uses the exact approved palette on the staff and public visitor routes.
2. The saved/system theme is applied before application CSS first paints.
3. No duplicate dark palette, old navy/purple surface, crimson primary action, white-on-blue primary button text, or broad class-substring dark surface selector remains in the audited styling layer.
4. Primary and secondary text, action foregrounds, semantic alerts and focus indicators meet the design's contrast/meaning rules.
5. All overlays, forms, navigation, tables, events and public cards follow the same dark roles.
6. Light mode remains unchanged and both themes switch correctly.
7. Desktop and mobile browser acceptance passes with no horizontal overflow, broken navigation, page errors or workflow regressions.
8. All web tests, typecheck, lint, build, Python visual-polish tests, required CI checks and Pages deployment verification pass.
