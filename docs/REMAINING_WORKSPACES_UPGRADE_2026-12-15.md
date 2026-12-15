# PCG Missions — Remaining Workspace Upgrade

**Scope:** Contacts, contact details, Follow-up, Events, Teams, Prayer, Staff accounts, Access requests and SMS surfaces.

**Explicit exclusions:** Chat and Overview. This refinement does not modify either workspace or their components.

## What changed

- Added a final theme-token-based presentation layer for the retained workspaces, applied after the existing design-system styles.
- Improved Contacts directory readability and the contact detail record surface.
- Made Follow-up workload figures more consistent and converted its long phone filter row into a horizontally scrollable set of larger touch targets.
- Refined event cards, event actions and flyer preview presentation.
- Strengthened the separation of the Teams index, detail and workload metrics.
- Improved the Prayer assignment and privacy presentation without changing which records are visible.
- Grouped staff-account and password-reset actions with their records.
- Added a complete visual treatment for the SMS sandbox while retaining the sandbox-only boundary and the distinct live-SMS unavailable state.

## Behaviour and security

This is a presentation-only change. It does not change API calls, database schemas, capability grants, role checks, branch/team/assignment scopes, prayer-request access, identity redaction, SMS provider configuration, or event closeout/approval rules.

## Verification

The regression test checks stylesheet import order, intended page coverage, exclusion of Chat and Overview selectors, responsive/touch rules, shared theme-token use and separation of sandbox from live SMS.

Physical iOS Safari and Android Chrome acceptance is not claimed by this source-level change.
