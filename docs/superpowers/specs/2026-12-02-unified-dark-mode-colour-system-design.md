# PCG Missions unified dark-mode colour system — design

**Status:** Approved by user on 2026-12-02  
**Date:** 2026-12-02

## Intent

Establish one deliberate, token-led dark appearance for the entire PCG Missions product. When dark mode is selected, the authenticated staff workspace, sign-in and recovery screens, public visitor website, event pages, forms, navigation, tables, dialogs, notifications and mobile layouts must all use the same visual language.

The purpose is not to make every part of the interface black. It is to create a predictable OLED-black canvas, clear charcoal content surfaces, a single interactive brand colour, restrained semantic alerts and consistently legible text. The existing light appearance and the user's saved/system theme preference remain intact.

## Decision

Use one shared dark design system at the document theme root. Every module maps its local component styles to that system. The public visitor website follows the same palette whenever the global theme is dark; it must not maintain its own navy/blue/red dark palette.

Keep the existing light-mode styling unchanged. Do not add independent theme state or component-level theme toggles.

## Goals

- Make `#000000` the page-level canvas throughout the application in dark mode.
- Use `#121212` for elevated interface surfaces, consistently across staff and public modules.
- Make `#3B82F6` the sole interactive brand colour for primary actions, links, active navigation and keyboard focus.
- Reserve `#EF4444` for urgent, error and destructive meaning, never ordinary brand decoration.
- Standardise primary and secondary text, outlines, dividers, hover/selected states and disabled states.
- Remove competing legacy dark-mode colours and hard-coded styles rather than layering increasingly broad overrides.
- Preserve layout, information architecture, workflows, permissions, content and responsive behaviour.
- Prevent a light-theme flash on first paint when a user has already selected dark mode.

## Non-goals

- No redesign of the light palette.
- No changes to data, APIs, authentication, permissions, branch isolation, notifications or business workflows.
- No new design framework or runtime dependency.
- No logo or brand-artwork recolouring.
- No blanket blue tint on every icon, illustration, chart or decorative element.
- No gradients, glass effects, neon accents or additional neutral surface levels in dark mode.

## Approaches considered

1. **Patch remaining exceptions.** Keep the current global override and add visitor-site and module-specific fixes. This is the smallest immediate diff, but preserves competing token systems and makes future regressions likely.
2. **One token-led dark system — recommended.** Define the dark palette once at the document root, map legacy application tokens to it, migrate module-specific variables to shared roles, and remove obsolete dark declarations. This has a larger initial audit, but makes the rules understandable and maintainable.
3. **Strict flat treatment.** Force nearly every component to black or charcoal with minimal distinctions. This is consistent at a glance but would flatten nested content, status communication and complex workflows.

**Selected direction:** Approach 2. The public visitor website is included in the same system, as confirmed in the conversation. The design retains the distinction between the black page canvas and charcoal interactive surfaces; it does not flatten all elements onto one colour.

## Core dark palette

| Role | Value | Approved use |
|---|---|---|
| Canvas | `#000000` | Document background, root viewport, page-level workspace, public-page background and exposed empty space |
| Elevated surface | `#121212` | Cards, panels, sidebar, topbar, mobile navigation, menus, drawers, modals, dialogs, form containers, inputs, table wrappers and public content cards |
| Primary brand / interaction | `#3B82F6` | Primary actions, links, active navigation, selected controls, interactive icons when they communicate action, focus indicators and information accents |
| Urgent / destructive | `#EF4444` | Error and urgent badges, destructive actions, validation errors and danger alerts only |
| Primary text | `#F8FAFC` | Headings, body copy, important values, labels and standard icons |
| Secondary text | `rgba(248, 250, 252, 0.65)` | Descriptions, supporting labels, metadata, helper text and low-emphasis copy |
| Border / divider | `rgba(255, 255, 255, 0.12)` | Card outlines, separators, input borders, table rules and navigation boundaries |

Do not introduce a second blue, a navy surface, a purple surface, a separate grey surface ladder or an unrelated red accent into dark mode. The only routine neutral backgrounds are the black canvas and the charcoal elevated surface. Use borders, spacing, typography and layout to establish hierarchy.

## Colour contrast and control foregrounds

The exact palette values were checked using WCAG relative-luminance contrast calculations:

- `#3B82F6` against `#000000`: approximately **5.71:1**.
- `#3B82F6` against `#121212`: approximately **5.09:1**.
- `#F8FAFC` against `#000000`: approximately **20.07:1**.
- `#EF4444` against `#000000`: approximately **5.58:1**.
- `#EF4444` against `#121212`: approximately **4.98:1**.
- The 65%-opacity secondary text composites to approximately `#A1A3A4` on black and `#A8A9AA` on charcoal, yielding approximately **8.29:1** and **7.96:1** respectively.

**Important button rule:** white text on `#3B82F6` is only approximately **3.52:1**, which is insufficient for ordinary-sized button text. Therefore, primary blue buttons use **black text/icons** (`#000000`) on the blue fill. This gives approximately **5.71:1** contrast. Do not sacrifice legibility to force white text onto the brand-blue button.

Links and blue interactive text use `#3B82F6` on the black or charcoal surface. Red status text uses `#EF4444` on those same dark surfaces. Do not communicate a status by colour alone: retain a readable status label and, where useful, a meaningful icon.

## Component usage rules

### Page and container surfaces

- The document, viewport, page shell and content gutters are `#000000`.
- Every elevated container uses `#121212`: cards, dashboard panels, navigation bars, forms, tables, popovers, menu surfaces, drawers, dialogs and public visitor cards.
- Inputs and selects use `#121212`, not a third almost-black colour. Use the standard border to define their edge.
- Use the standard border token on container boundaries and dividers. Do not add blue or red outlines to ordinary cards.
- Do not use gradients or navy backgrounds to distinguish a hero. A hero may use the same black canvas or charcoal surface and may use restrained blue typography or a blue action.

### Brand and interactive states

- Primary buttons: blue fill; black foreground; no red or white-text blue variant.
- Secondary buttons: charcoal fill, standard border, primary text; blue only for hover/focus or a clear interactive cue.
- Text links: blue, with a visible non-colour affordance such as underline on hover/focus or a clear link treatment.
- Active navigation and selected tabs: blue text/icon and a restrained translucent blue selection background. Do not use red for active state.
- Focus: visible 2px blue outline with offset; must not be clipped by containers. Keep keyboard focus distinct from hover.
- Hover: do not create a new neutral surface colour. Use a subtle blue-tinted state for interactive selection/hover where needed.
- Disabled: reduce element emphasis and preserve readable text; do not imply that a disabled control is merely a normal active control in a different brand colour.

### Semantic states

- Crimson `#EF4444`: urgent, error, destructive, validation failure and notification attention. A destructive button may use a red fill with black foreground; confirmation and clear action wording remain mandatory for destructive operations.
- Success: retain a restrained green semantic indicator.
- Warning: retain a restrained amber semantic indicator.
- Informational and selected states: use the primary blue.
- These status colours are not additional brand colours. Keep them confined to components whose meaning is genuinely semantic, and pair each with a word/icon.

### Text and icons

- Headings and principal values use `#F8FAFC`.
- Supporting copy, metadata and helper text use the 65%-opacity secondary token.
- Do not lower important instructions, form labels, table values or error explanations to decorative low contrast.
- Icons inherit the text or action colour of the control they belong to. Do not make every icon blue.
- Avoid pure white (`#FFFFFF`) for large blocks of ordinary text; keep `#F8FAFC` as the primary text colour.

### Tables, charts and data views

- Table container: `#121212`; table header: same surface; dividers: standard border.
- Body copy follows primary/secondary text roles. Row hover must remain subtle and must not use a new blue-grey surface.
- Charts use blue for the primary series, and semantic red/green/amber only when the series represents danger/success/warning. Use labels, markers, patterns or line styles so meaning is not conveyed by colour alone.

## Scope and architecture

The current implementation already has a root `ThemeProvider` and imports `web/src/dark-mode-black.css` last in `web/src/main.tsx`. Keep one theme state source and the existing local-storage/system-preference behaviour.

The audit found independent dark styling that conflicts with the desired contract:

- `web/src/components/PublicVisitorSite.css` defines its own dark palette using navy page/hero surfaces, darker blue panels, `#60A5FA` and red primary calls to action.
- `web/src/workspace-layout-polish.css` contains dark-only blue gradients, navy selected states, a navy table heading and a navy prayer-privacy note.
- `web/production.css` retains an older dark-first navy token set and fixed dark-mode scrollbar, surface and focus colours.
- `web/src/frontend-system.css` and older component styles contain hard-coded colours and semantic states which must be checked before removing overrides.
- The current `dark-mode-black.css` uses broad class-substring selectors and `!important` rules. Those are difficult to reason about and can style elements based on incidental class names.

Implementation should keep the shared token definitions central, map any required legacy aliases to those tokens, and migrate component-specific CSS to consume semantic tokens. Replace broad substring selectors with explicit, audited component selectors. Remove obsolete dark declarations where their replacement is verified; do not blindly delete light-mode rules or semantic status styling.

The public visitor site's local variables (`--visitor-bg`, `--visitor-surface`, `--visitor-ink`, `--visitor-muted`, `--visitor-line`, `--visitor-brand`, `--visitor-red`, and related roles) should map to the shared dark tokens when dark mode is active. Public hero, navigation, event cards, calls to action, content cards, alerts, links and dialogs must follow the same semantic usage rules. Its light-mode values remain unchanged.

The theme must be applied before first paint for users with an explicit saved theme, avoiding a flash of the light palette while React starts. The runtime theme-colour metadata must follow the selected theme. The static PWA manifest fallback must be handled without changing the user's light-mode appearance after startup.

## Anti-goals and failure conditions

The result is not accepted if any of these remain in dark mode:

- Navy, purple, or blue-grey page/card backgrounds used as a separate brand surface.
- Crimson primary calls to action, active navigation or ordinary section accents.
- White text on ordinary-sized `#3B82F6` buttons.
- A separate public visitor dark palette.
- A new grey surface ladder, gradient/glass treatment or broad class-name selector used as a substitute for module audit.
- Unreadable muted copy, missing focus indicators, clipped focus rings or status meaning communicated only by colour.
- A light-mode regression, layout change, workflow change or data/authentication change.

## Acceptance criteria

1. In dark mode, the document and every page-level shell render `#000000`.
2. All audited elevated containers and form controls render `#121212`, with the standard 12% white border where an outline is needed.
3. The primary interactive colour is `#3B82F6`; blue buttons use black foreground text.
4. Crimson appears only in dangerous, urgent, error or destructive contexts.
5. Primary and secondary text use the approved values consistently.
6. Staff workspace, authentication/recovery, public visitor pages, events, overlays and mobile layouts all inherit the same palette.
7. No legacy dark-only navy/purple/accent values remain in the audited theme layer or override component styling.
8. Light mode remains visually and functionally unchanged.
9. Saved theme preference is applied before first paint; runtime browser theme metadata follows the selected theme.
10. Type-check, lint, unit tests, production build and route-level visual regression checks pass.

## Verification plan

- Add or update a theme-token contract test for exact token values and legacy alias mappings.
- Add a stylesheet guard for known conflicting dark-mode declarations in the audited files, without rejecting legitimate light-mode colours or semantic status tokens.
- Verify the public visitor site's dark variables and main action contrast.
- Verify login/recovery, overview, visitors/detail, follow-up, teams/staff, events/public event pages, reports, prayer, settings, tables, forms, dropdowns, dialogs and notifications.
- Check desktop and mobile layouts, including the mobile navigation and bottom navigation.
- Check keyboard focus, disabled controls, empty/loading/error states and long content.
- Capture route screenshots in both dark and light modes where the existing browser test infrastructure permits; compare light-mode baselines to detect regressions.

## Constraints and implementation calls

- Keep React, TypeScript, Vite and the current root theme provider.
- Do not introduce dependencies for colour management.
- Keep the current light theme and global theme preference semantics.
- Use semantic CSS custom properties as the single contract; any legacy aliases are compatibility mappings, not independent palettes.
- Use explicit component selectors when a component requires a special semantic treatment.
- Preserve existing responsive layout and all product behaviours.

## Approval gate

This document is the proposed design only. No product code changes should be made until it is approved. After approval, create a task-by-task implementation plan with tests first, implement on an isolated branch, request a code review, and deploy only after CI and visual checks pass.
