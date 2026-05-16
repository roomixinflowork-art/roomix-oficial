# Roomix UI/UX Audit Rules

## Status

Active internal guideline for UI/UX audits and future interface improvements.

## Purpose

Roomix uses the local skills `ui-ux-design-pro` and `ui-ux-pro-max` only as advisory support for interface audits. They may help identify UI/UX logic, visual hierarchy, operational clarity, accessibility issues, component consistency, screen flows, and visual noise.

These skills do not override Roomix product rules, tenant isolation rules, permissions, business rules, existing design tokens, light/dark themes, or approved brand identity.

## Non-Negotiable Boundaries

- Do not change the Roomix color palette.
- Do not replace or redesign the existing light and dark themes.
- Do not rebuild the visual identity.
- Do not change backend logic, authentication, permissions, integrations, commercial rules, or profile-based access.
- Do not apply broad global UI changes without approval.
- Do not remove existing functionality.
- Do not create new product modules during an audit.
- Do not alter sensitive copy, commercial rules, or permission semantics without explicit approval.
- Do not expose secrets, tokens, raw internal IDs, credentials, provider payloads, raw FNRH data, raw payment data, or internal actions to regular users.

## Required Audit Flow

Every Roomix UI/UX improvement must follow this order:

1. Analyze the current screen or screenshot.
2. Diagnose UX problems, accessibility gaps, hierarchy issues, and visual noise.
3. Propose the new layout logic and interaction model.
4. Validate security, tenant scope, role permissions, and sensitive-data exposure risks.
5. Implement only approved, scoped changes.
6. Validate with the relevant frontend, build, visual, and security checks.

No screen should be refactored directly from a generic design suggestion. The diagnosis must be grounded in the existing Roomix screen, its operational task, and the current component system.

## Information Hierarchy

- Each screen must have a clear operational job.
- The most important operational information must be visible before secondary details.
- Headings, labels, counters, statuses, alerts, and action groups must form a predictable scan path.
- Dense operational screens should prioritize comparison, scanning, and repeated work over decorative composition.
- Avoid hero-scale text, marketing layout patterns, and promotional language inside operational SaaS surfaces.

## Primary Action Per Screen

- Each screen should have one clear primary action aligned with the user's current task.
- Secondary actions must be visually subordinate and grouped near their context.
- Destructive, irreversible, external-send, payment, FNRH, integration, automation, and reservation-mutating actions must require explicit human confirmation and backend authorization.
- Critical actions must not be hidden behind ambiguous icons or unclear labels.

## Text, Noise, and Microcopy

- Reduce small text that competes with operational data.
- Prefer short, task-oriented labels over explanatory paragraphs inside the product UI.
- Keep helper text close to the field or action it explains.
- Do not rewrite sensitive commercial, legal, permission, or policy copy without approval.
- Do not use visible UI copy to explain internal implementation details, tokens, provider names, stack traces, raw IDs, or hidden permissions.

## Grouping and Layout

- Group information by user task, not by database shape.
- Keep related fields, filters, statuses, and actions close together.
- Separate monitoring, editing, approval, history, and configuration flows when mixing them would increase risk.
- Use spacing and sectioning to reduce cognitive load without creating decorative card clutter.
- Avoid nested cards and repeated framed containers that make the page heavier without clarifying the task.

## Cards, Tables, Modals, Drawers, and Tabs

Cards:
- Use cards for repeated records, compact summaries, or isolated tools.
- Do not use cards as generic page sections when an unframed layout or full-width band is clearer.
- Keep card actions local to the card's record and permission scope.

Tables:
- Use tables for comparison, operations, logs, reservations, payments, guests, rates, inventory, and repeated records.
- Support readable status, filters, sorting, empty state, loading state, and permission-safe action visibility.
- Do not place raw secrets, credentials, tokens, or internal provider payloads in tables.

Modals:
- Use modals for focused decisions, confirmations, and short forms.
- Modals must have accessible focus handling, escape/cancel routes, clear title, and explicit primary/secondary actions.
- Do not use modals for long, multi-step operational flows when a page or drawer would be clearer.

Drawers:
- Use drawers for contextual detail, side-by-side review, record inspection, and non-destructive edits.
- Drawers must preserve the user's location in the workflow and avoid hiding required context.

Tabs:
- Use tabs for peer sections in the same context.
- Do not use tabs to hide required steps, permission boundaries, or unrelated modules.
- Tab labels must be stable, short, and operationally meaningful.

## States

Every audited screen must define:

- Empty state: explains what is absent and the next safe action.
- Loading state: reserves layout space and avoids layout jump.
- Error state: explains the problem without exposing stack traces, secrets, raw provider payloads, or sensitive IDs.
- Success state: confirms what changed, where, and whether follow-up is required.
- Disabled state: explains why an action is unavailable when useful and safe.
- Partial-data state: distinguishes unavailable data, permission-limited data, and real zero values.

## Responsiveness

- Screens must work on mobile, tablet, and desktop without horizontal overflow.
- Tables and dense records need a deliberate mobile strategy: responsive columns, detail drawers, or stacked summaries.
- Touch targets must remain usable on mobile.
- Fixed-width elements must use responsive constraints.
- Text must not overlap controls, counters, cards, tabs, or navigation.

## Accessibility

- Preserve visible focus states and keyboard navigation.
- Use semantic headings in order.
- Icon-only buttons need accessible labels.
- Color must not be the only way to convey status or severity.
- Normal text contrast should meet WCAG expectations in both light and dark themes.
- Forms need visible labels, clear errors near fields, and predictable tab order.
- Motion must be purposeful and respect reduced-motion preferences.

## Light and Dark Theme Consistency

- Keep the existing Roomix theme architecture intact.
- Use existing Tailwind tokens, semantic classes, and component conventions.
- Do not introduce raw color values in components unless the design system already allows that pattern.
- Validate that status colors, borders, shadows, disabled states, focus states, charts, and overlays remain readable in both themes.
- Any proposed theme-level change requires separate approval before implementation.

## Visual Security

- Never expose API keys, service tokens, session cookies, payment credentials, provider secrets, raw webhooks, or raw FNRH payloads.
- Avoid showing raw `accountId`, `propertyId`, `reservationId`, `guestId`, `paymentId`, provider IDs, or integration IDs to regular users unless there is an explicit operational reason and permission check.
- Internal diagnostics, audit traces, and provider actions must be visible only to authorized internal roles.
- Error and debug UI must mask sensitive values.
- LLM-facing context must be summarized and sanitized; prefer counts, statuses, and safe labels over raw PII.
- UI proposals must state whether role-based visibility, tenant isolation, or destructive-action confirmation is affected.

## Audit Output Template

Each screen audit should produce:

- Screen and workflow being evaluated.
- Current primary action.
- Key UX issues.
- Accessibility concerns.
- Visual noise and hierarchy issues.
- Security and permission risks.
- Proposed layout logic.
- Components affected.
- Validation needed before implementation.
- Explicit note when no implementation is approved yet.

## Skill Usage Notes

- Use `ui-ux-design-pro` and `ui-ux-pro-max` as supporting critique and checklist sources.
- Use `frontend-ui-engineering` and `roomix-agent-ui` to keep output native to Roomix.
- Use `security-and-hardening` and `roomix-multitenant-security` whenever a screen exposes property, reservation, guest, payment, integration, automation, user, FNRH, or LLM context data.
- Treat external design recommendations as suggestions only. Roomix constraints, existing UI patterns, tenant isolation, and human approval take precedence.
