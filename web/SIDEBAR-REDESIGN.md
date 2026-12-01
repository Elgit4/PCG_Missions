# PCG Missions — Telegram-inspired workspace navigation

**Status:** Design and implementation in progress
**Target:** Staff PWA workspace shell
**Base:** Current capability-filtered staff navigation and existing PCG Missions design/UX contracts

## Design intent

Refresh the staff workspace navigation using the spatial clarity of Telegram's desktop sidebar: an inset, rounded, dark navigation surface; a compact menu-and-search control row; clear grouped navigation; and a restrained content workspace beside it. This is an adaptation, not a Telegram clone. The interface remains an operational church-ministry tool.

## Visual system

- Keep Inter Variable and the established PCG navy/blue, crimson, white and neutral palette.
- Use a deep charcoal/navy sidebar in both light and dark themes, with high-contrast labels and quiet separators.
- Use PCG blue for active navigation and focus. Reserve crimson for urgent or destructive states, not routine active states.
- Use a softly tinted workspace canvas, thin borders and modest shadows. No patterned wallpaper, purple, green accent system, neon, oversized gradients or excessive glass effects.
- Keep the existing PCG brand mark, product wording and ElTech attribution. Do not duplicate branding.

## Desktop layout

- At desktop widths, inset the shell from the viewport with a consistent 16px outer gutter and gap between the sidebar and workspace.
- The sidebar is a floating panel with a 20–22px radius, fixed viewport-relative height, and its own vertical navigation scroll region.
- Brand row sits first. A compact toolbar follows with a collapse/menu control and a search field on the same row.
- Navigation remains grouped as Workspace, Ministry and Administration. Only pages already granted by the active staff session are rendered.
- The active page has a quiet blue surface and a narrow blue leading marker. Follow-up workload counts remain visible and textual.
- Sidebar footer retains the access-scope explanation, staff identity/active role and sign-out action.
- Collapse mode is a narrow icon rail. Icons keep accessible names and tooltips; labels and the search field are visually removed without changing access or route state.
- Main content remains the existing workspace. The top bar keeps notifications, theme switching and refresh controls.

## Search and interaction

- Sidebar search filters only the currently available navigation labels. It does not search contacts, notes, staff records or other private data.
- Search is local, case-insensitive and clearable. No results produce a concise empty state. Filtering never changes permissions or selected page.
- Desktop collapse is reversible and does not navigate away.
- On narrow screens, the sidebar becomes an off-canvas drawer opened by the top-bar menu control. Selecting a destination or activating the scrim closes it; Escape closes it as well.
- Preserve the current mobile bottom navigation for frequent destinations. The drawer remains the route to less-frequent granted pages.
- The current page remains visible in the top bar and content region regardless of sidebar filter state.

## Responsive contract

- Wide desktop: full floating sidebar and content workspace.
- Compact desktop/tablet: narrower sidebar with scroll-safe navigation; content must not overflow.
- Mobile (760px and below): no persistent sidebar; use the off-canvas drawer and retain the existing bottom navigation and safe-area clearance.
- Verify at 360×800, 390×844, 768×1024, 1280×800 and 1440×900.

## Accessibility and security

- Preserve semantic navigation landmarks, aria-current, visible focus, keyboard reachability and reduced-motion support.
- All icon-only controls have explicit accessible names and titles; primary sidebar controls and nav rows target 44px touch/click height.
- Drawer open/close state is exposed with aria-expanded; Escape and scrim close are supported.
- Do not derive access from role names. Continue to use the server session capability helpers and the existing availablePages list as the sole navigation source.
- The frontend remains presentation-only; backend authorization is unchanged and authoritative.
- Do not persist private data or search content. The navigation filter is transient UI state.

## Acceptance checklist

- Existing routes and page rendering remain unchanged.
- Every role sees only its existing granted pages.
- Desktop collapse and expand work without layout overflow.
- Search filters visible navigation only and can be cleared.
- Mobile drawer opens, closes by destination, scrim and Escape; bottom navigation still works.
- Light and dark themes retain readable contrast.
- Keyboard focus, accessible labels, reduced motion and safe-area padding are preserved.
- Primary/secondary sidebar text meets WCAG AA contrast against its assigned surface.
- Typecheck, lint, frontend tests, build and preview/browser checks pass before merge.