# ADR — Roomix Platform Console & Superadmin Separation

> **⚠️ Superseded by [platform-console-independent-app.md](./platform-console-independent-app.md) (2026-05-26).**
> The decision to mount the Console as a SaaS view (sections 1–3 below) was
> rolled back the same day. Authentication, audit, and "unavailable[]"
> contracts described in this ADR remain in force; the rendering decisions
> have been replaced by the independent-app architecture.

- **Status:** Adopted (2026-05-26), superseded same day
- **Owners:** Jarvis Orchestrator + Frontend Design Agent + Security/Hardening Agent
- **Skills referenced:** spec-driven-development, planning-and-task-breakdown, incremental-implementation, api-and-interface-design, security-and-hardening, frontend-ui-engineering, doubt-driven-development, documentation-and-adrs

## Problem

Roomix has three independent codebases that must talk to each other:

- **Roomix SaaS** (`remix_-roomix-v6.7.1-github-v1.0/`): the multi-tenant
  product clients use to manage their properties (reservations, FNRH,
  billing, channel manager mappings, etc.).
- **Roomix Channel Manager** (`Protótipo Romix Channel Manager Premium/`):
  the prototype that handles inbound/outbox sync with OTAs (Booking,
  Airbnb, Expedia, Direct).
- **Roomix Internal Operations**: an internal "Mission Control" tower
  for the Roomix team — global overview of every property, plan,
  channel manager status, FNRH compliance, agents and audit logs.

Until now the internal tower existed only as a Cloud Design / Claude
Design handoff bundle (`Roomix SAAS Plataform Console-handoff.zip`)
with mock data. There was no way to:

1. View global metrics across all client properties from inside the
   SaaS.
2. Guarantee that ordinary client users (Property Admin, Reception,
   Housekeeping, etc.) can never reach the internal console — neither
   from the sidebar nor via URL injection.
3. Surface Channel Manager / FNRH / billing / agent health in one
   place for the internal team without bypassing the existing
   tenant-isolation rails.

We needed a way to "give the front-end life" — wire it to real data
where available, mark sections that still aren't connected as such
instead of inventing numbers, and gate everything behind
`SUPER_ADMIN_ROOMIX`.

## Decision

We added a new internal-only module called **Platform Console** that
lives inside the Roomix SaaS application but is rendered through an
entirely separate visual shell, scoped CSS, and isolated route.

### Where the module lives

- New directory: [src/platform-console/](../../src/platform-console)
  - `PlatformConsoleApp.tsx` — entry component (sidebar + topbar +
    impersonation banner + command palette + view switching).
  - `PlatformConsoleShell.tsx` — Sidebar, Topbar, ImpersonationBanner,
    CommandPalette atoms.
  - `components.tsx` — Icon adapter (kebab-case → lucide-react),
    Badge, Metric, Panel, Sparkline, ChannelPill, plan/CM/FNRH/sev
    badges, formatters.
  - `views/Overview.tsx`, `Properties.tsx`, `Clients.tsx`,
    `Payments.tsx`, `ChannelManager.tsx`, `Overbookings.tsx`,
    `Fnrh.tsx`, `AgentCenter.tsx`, `Agents.tsx`, `Automations.tsx`,
    `Logs.tsx`, `Settings.tsx`.
  - `hooks/useConsoleData.ts` — fetches `/api/platform/console/overview`,
    falls back to local demo dataset on auth/network failure.
  - `services/platformConsoleApi.ts` — read-only HTTP adapter.
  - `mockData.ts` — local demo dataset (used only when the backend
    aggregator is unavailable; the UI renders a "dados demo" hint and
    the source is tagged `"demo"` so nothing is presented as live data
    by mistake).
  - `styles/platform-console.css` — full Cloud Design CSS, scoped
    under `#platform-console-root` so it does NOT leak into the rest
    of the SaaS.
  - `types.ts` — domain types shared with the backend adapter.

### Route + access control

- Added new `View` value `"platform-console"` to `src/App.tsx`.
- Added to `APP_VIEWS` and `APP_VIEW_SET` so the SaaS router accepts
  `?view=platform-console`.
- Added to `INTERNAL_ONLY_MODULES` so it is automatically stripped from
  client-facing module lists (`sanitizePropertyModules`).
- Added to `canUseInternalRoomixModules`-gated branch inside
  `getAllowedViewsForUser` so only `SUPER_ADMIN` /
  `SUPER_ADMIN_ROOMIX` operators see it.
- Sidebar entry rendered only when `canOpenInternalModules` is true.
- Render block in App.tsx double-checks the role at runtime:
  - If `canUseInternalRoomixModules(currentUser)` → renders
    `<PlatformConsoleApp ... />`.
  - Else → renders a 403/"Acesso restrito" panel even if the URL is
    forged.

### Visual scoping

The Cloud Design CSS is a fully bespoke dark theme with custom
fonts, surfaces, and component classes (`.btn`, `.panel`, `.sidebar`,
`.metric`, etc.). To preserve the design 1:1 without bleeding into
the rest of the SaaS, we:

- Replaced `:root { --bg-base: ...; ... }` with
  `#platform-console-root { --bg-base: ...; ... }` so all CSS
  variables only resolve inside the console wrapper.
- Replaced `html, body, #root { background: ...; color: ...; ... }`
  with `#platform-console-root { ... height: 100%; min-height: 100vh; ... }`
  so the dark surface only applies when the console is mounted.
- Mounted the whole console inside
  `<div id="platform-console-root">` so all rules resolve only inside
  that subtree.

### Backend adapter

New endpoint:

- **GET** `/api/platform/console/overview`
  - Guarded by `requirePlatformSuperadmin("platform_console_overview", "platform_console")`.
  - Aggregates real data:
    - **Properties** — `getInventoryStore().listProperties(security)`
    - **Overbookings** — `listOverbookingIncidents({ status: "open" })`
      per property (capped at 50 for the initial request budget).
  - For sections that are NOT yet connected to a real adapter
    (`alerts`, `timeline`, `cmTable`, `cmFeed`, `overbookings_detail`,
    `agents`, `approvals`, `clients`, `billing`, `logs`, `fnrh`,
    `plansData`) the endpoint returns empty arrays AND lists those
    section keys in a top-level `unavailable: string[]` field. The
    client surface renders these as "não conectado" hints — it never
    invents numbers.
  - The response always carries `source: "backend"` so the UI knows
    the payload came from the server.
  - Every read is logged via `recordPersistentAudit` +
    `recordAuditEvent` with the resource `platform_console`.

### Client-side fallback

`hooks/useConsoleData.ts` tries `/api/platform/console/overview`. If
it 401/403/500s or the network errors out, it switches to the local
`demoOverview` dataset and tags the payload `source: "demo"`. The
UI then renders a clearly-labelled "dados demo" banner so the
operator never confuses fictional data with production data.

### Impersonation flow ("Visualizar como propriedade")

- The console exposes "Entrar como superadmin" and "Visualizar como
  propriedade" actions on every property row.
- They call `onImpersonateProperty(name, id)` which delegates to the
  existing `handlePreviewAsOwner(property)` flow already used by
  PlatformAdminView.
- The console keeps its own ImpersonationBanner on top with the
  property name, a "modo seguro" badge, a "Ver logs da sessão" link,
  and a "Voltar ao Console" button.

### What is intentionally NOT implemented yet

- Channel Manager real-time feed bridge between SaaS and the
  Protótipo Romix Channel Manager Premium project. The endpoint
  surfaces `cmTable`/`cmFeed` as `unavailable` so the UI shows
  "não conectado" instead of mock numbers. The cross-project bridge
  will be a follow-up ADR.
- Roomix Demo property auto-provisioning in production. The console
  renders a `tags: ["safe-env"]` badge on any property whose name
  contains "Demo" or "Roomix", but it does not auto-create a demo
  property in production environments. Manual seeding via
  `npm run qa:reset` remains the only path.
- All write actions: changing plan, activating gateway, activating
  OTA production, activating FNRH production, sending guest
  comms, resolving overbookings globally. The UI shows these
  as read-only with a "lock" notice; runtime support is gated by
  a future human-approval flow.

### Tests

- New smoke: [scripts/platform-console-smoke.ts](../../scripts/platform-console-smoke.ts).
  - Unauthenticated → 401.
  - Property owner → 403 SUPERADMIN_REQUIRED.
  - Superadmin → 200 with valid shape, source=`backend`,
    unavailable[] populated, no sensitive markers.
- Wired into `npm test` and exposed as `npm run platform:console:test`.

### Why this approach over alternatives

| Option considered | Rejected because |
|---|---|
| **Add the console to the existing `platform-admin` view** | Would force the Cloud Design into the existing Roomix design tokens; spec required preserving 100% of the design. |
| **Make the console a separate top-level SPA at `/platform`** | Would require duplicating auth, session, and feature flag infrastructure; the existing SaaS already gates `INTERNAL_ONLY_MODULES`. |
| **Embed the Cloud Design via an `<iframe>`** | Loses keyboard navigation, command palette, and impersonation hand-off; complicates CSP and session sharing. |
| **Add a separate Express app on a different port** | More moving parts on Railway; the SaaS already runs `tsx server.ts` on the same origin. |

The chosen approach — internal module + scoped CSS + new aggregator
endpoint — keeps a single deploy unit, reuses the existing
session/auth/audit infrastructure, and preserves the design verbatim.

## Consequences

### Positive

- Roomix internal team gets one place to see global properties,
  overbookings, channel manager status (when wired), FNRH (when
  wired), agents, audit logs, and impersonation handoff.
- Clients never see the console — neither in sidebar, view list,
  nor by URL injection.
- The CSS bundle does not regress the rest of the SaaS because it
  only applies inside `#platform-console-root`.
- The `unavailable` contract makes it explicit which sections still
  need backend work; future PRs can drop sections from the list as
  they are wired.

### Negative / open

- The console reads `properties` and `overbookings` only; everything
  else is empty until follow-up ADRs wire `billing`, `cm`, `fnrh`,
  `agents`, `clients`, `logs`, `alerts`, `timeline`. Each one needs
  its own data adapter and tests.
- The Channel Manager cross-project bridge is undefined; today the
  console treats CM data as `unavailable`.
- The smoke can only run on Node ≥22 (the project engine), so local
  Node 20 environments cannot run it without upgrading.
- The CSS scoping relies on `#platform-console-root` being the only
  ancestor; nested portals would need to inherit the scope manually.

## Next steps

1. Wire `cmTable` / `cmFeed` via a Channel Manager bridge adapter.
2. Wire `fnrh` via the existing FNRH service.
3. Wire `billing` / `clients` via `getBillingStore().getSummary()`
   per property + aggregate.
4. Wire `logs` via the existing audit_logs table with strict
   sanitization (no secrets, no PII payloads).
5. Wire `agents` via the existing roomix agents service.
6. Provision a "Roomix Demo" property with safe-env tag.
7. Add a "view as property" deep audit log entry whenever
   impersonation happens from the console.
8. Build a follow-up ADR for the SaaS ↔ Channel Manager bridge.
