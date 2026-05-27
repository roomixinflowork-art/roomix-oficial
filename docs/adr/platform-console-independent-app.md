# ADR — Roomix Platform Console as an Independent App

- **Status:** Adopted (2026-05-26) — supersedes the "console embedded in SaaS" approach captured in [platform-console-and-superadmin-separation.md](./platform-console-and-superadmin-separation.md).
- **Owners:** Jarvis Orchestrator + Frontend Design Agent + Security/Hardening Agent + Documentation/ADR Agent
- **Skills referenced:** spec-driven-development, planning-and-task-breakdown, incremental-implementation, api-and-interface-design, security-and-hardening, doubt-driven-development, frontend-ui-engineering, documentation-and-adrs, git-workflow-and-versioning.

## Problem

The first integration mounted the Platform Console as an *internal view*
inside the Roomix SaaS:

- A new value `platform-console` in the `View` union.
- Route by query-string `?view=platform-console`.
- Sidebar entry inside the SaaS shell (gated by `canOpenInternalModules`).
- React module `src/platform-console/` bundled with the SaaS client.
- Console CSS shipped to every browser that opened the SaaS — including
  property owners, reception, housekeeping, etc.

That approach failed three architectural smell tests we always apply:

1. **Blast radius.** A CSS or JS bug in the internal console could
   regress the SaaS bundle that every customer downloads.
2. **Bundle exposure.** The Cloud Design dark theme, internal feature
   strings, and even debug-only hints traveled to every client browser
   in plain text, even though the runtime gate hid them.
3. **Deploy coupling.** The internal team could not ship a Console
   change without redeploying the customer-facing SaaS.

The user pushed back: "isso está arquiteturalmente errado". They are
correct — internal tooling should live in its own deploy unit.

## Decision

Extract the Platform Console into a fully independent Vite app at
`C:\Users\ADM\Documents\roomix-platform-console\` (sibling to the SaaS
and the Channel Manager prototype). Reuse the backend aggregator we
built (`/api/platform/console/overview`), but stop shipping any of the
Console UI from the SaaS bundle.

### What was removed from the SaaS

| Change | File | Reverted to |
|---|---|---|
| `"platform-console"` removed from `View` union | `src/App.tsx` | original 20 values |
| Removed from `APP_VIEWS` | `src/App.tsx` | original list |
| Removed from `INTERNAL_ONLY_MODULES` | `src/App.tsx` | `{platform-admin, agent-center, roomix-agents}` |
| Removed from `getAllowedViewsForUser` internal allowlist | `src/App.tsx` | original 3 entries |
| Sidebar item removed | `src/App.tsx` | only `platform-admin` shows for superadmin |
| Render block removed | `src/App.tsx` | n/a |
| Fallback `view !== "platform-console"` removed | `src/App.tsx` | n/a |
| Import `PlatformConsoleApp` removed | `src/App.tsx` | n/a |
| `src/platform-console/` directory | filesystem | deleted (moved to new app) |

After cleanup the SaaS bundle dropped:

- CSS: 242.10 kB → **219.61 kB** (−22.5 kB) — the scoped Cloud Design
  CSS is gone.
- JS: 3,694.52 kB → **3,440.61 kB** (−254 kB) — all Console views,
  shell, components, mock data and icon adapter removed.

### What was kept in the SaaS (intentional)

These pieces are part of the backend API surface, not the customer UI,
so they remain useful and stay:

- **`server.ts`** — endpoint `GET /api/platform/console/overview`
  guarded by `requirePlatformSuperadmin(...)`. Returns JSON; the
  Console app is its only consumer.
- **`scripts/platform-console-smoke.ts`** — verifies the endpoint's
  401/403/200 behavior end-to-end.
- **`package.json`** — `npm run platform:console:test` script wired
  into `npm test`.
- **`docs/adr/platform-console-and-superadmin-separation.md`** — kept
  as historical record; this ADR (independent-app) supersedes its
  rendering decisions but the security and audit decisions still apply.

### Where the new app lives

```
C:\Users\ADM\Documents\
├── remix_-roomix-v6.7.1-github-v1.0\        ← Roomix SaaS (customer)
├── Protótipo Romix Channel Manager Premium\ ← Channel Manager
├── roomix console\                          ← Cloud Design handoffs
└── roomix-platform-console\                 ← NEW: independent Console
    ├── package.json
    ├── vite.config.ts          (proxy /api → http://localhost:3000)
    ├── tsconfig.json
    ├── index.html
    ├── .env.example            (VITE_ROOMIX_API_BASE)
    ├── scripts/build-smoke.ts
    └── src\
        ├── main.tsx
        ├── App.tsx             (AuthProvider + route gate)
        ├── auth\
        │   ├── api.ts          (login, me, logout)
        │   └── AuthContext.tsx (state machine: checking → ...)
        ├── views\
        │   ├── LoginScreen.tsx
        │   └── DeniedScreen.tsx
        ├── styles\auth.css     (login/denied dark theme)
        └── platform-console\   (full Cloud Design port,
                                  unchanged from the SaaS integration)
```

### How the apps talk

```
Browser (localhost:5174)
       │
       │ fetch /api/...
       ▼
Vite dev server (5174) ── proxies /api → ──▶ Roomix SaaS API (3000)
       │                                       │
       │ HTML/JS/CSS                           │ sets HttpOnly cookie
       │                                       │ on response
       ▼                                       ▼
Console SPA                              audit_logs + persistent audit
```

- The Console **never** holds a token. The HttpOnly cookie set by the
  SaaS travels first-party because the browser sees the cookie path as
  `localhost:5174` (the proxy origin), and Vite forwards it back to
  `localhost:3000` for every request.
- The Console **never** stores credentials in `localStorage`,
  `sessionStorage`, or URL query strings.
- The Console **never** calls the Channel Manager directly from the
  browser. If/when CM data is wired, the bridge is
  `Console → SaaS API → Channel Manager`, so no service token is
  exposed in the bundle.

### Login flow

1. Browser loads `http://localhost:5174/`.
2. `AuthProvider` calls `GET /api/auth/me` (proxy → SaaS).
3. Three branches:
   - 401 → `<LoginScreen />`.
   - 200 with `securityRole === "SUPER_ADMIN_ROOMIX"` → mount
     `<PlatformConsoleApp />`.
   - 200 with any other role → `<DeniedScreen />`. The cookie still
     belongs to the SaaS, so the operator can "Sair desta conta" and
     try again.
4. `POST /api/auth/login` on submit; on success the cookie is set and
   `<PlatformConsoleApp />` mounts.
5. `POST /api/auth/logout` clears the cookie via `Set-Cookie` clear
   header.

### "Visualizar como propriedade" — deep-link only

For this sprint the action is intentionally minimal:

- Operator clicks "Entrar como superadmin" on a property row.
- Console calls `window.open("http://localhost:3000/?propertyId=<id>",
  "_blank", "noopener,noreferrer")`.
- The SaaS opens in a new tab; the same superadmin cookie is already
  present so the operator is logged in.
- **No token is ever passed in the URL.** Only the `propertyId`.

A proper SSO/impersonation handshake (audited with an `impersonation_start`
log entry, plus a banner in the SaaS chrome) is deferred to a follow-up
ADR — implementing it carelessly would risk a tokens-in-URL anti-pattern.

### What we kept "não conectado" on the backend

The aggregator endpoint still emits `unavailable: string[]` for sections
that have no real adapter yet:

`alerts, timeline, cmTable, cmFeed, overbookings_detail, agents,
approvals, clients, billing, logs, fnrh, plansData`.

The Console renders a "dados demo" hint when the entire payload falls
back to the local dataset (network failure), and a "não conectado"
hint per section when the backend explicitly flags it. No section
fabricates production numbers.

## Consequences

### Positive

- Customer SaaS no longer ships any Console code or CSS.
- Console has its own deploy unit, dev server, build, and bundle size
  (≈330 kB JS, 26 kB CSS gz ≈100 kB total — versus the SaaS's 3.4 MB).
- The proxy keeps cookies first-party in dev without needing CORS or
  custom `Domain=` attributes upstream.
- Role gate is now a **two-layer defense**: client-side
  `AuthContext` blocks the UI; server-side `requirePlatformSuperadmin`
  blocks every `/api/platform/*` route even if the client gate is
  bypassed.

### Negative / open

- Each Console environment will need its own DNS record and TLS cert
  in production (`console.roomix.com.br` or similar).
- The Vite proxy is a dev-only construct; the prod deploy needs either
  a reverse proxy at the edge (Cloudflare worker, Nginx) or a real
  CORS configuration in `server.ts`. Today neither is implemented —
  documented as a follow-up.
- Smoke coverage of the independent app is build-only
  (`npm run smoke` runs `tsc --noEmit` + `vite build` + a "no
  production hostname in bundle" assertion). A Playwright run against
  the live combo will be added once the local-dev story is stable.

## Next steps

1. Wire `cmTable` / `cmFeed` adapter via SaaS → Channel Manager bridge.
2. Wire `fnrh`, `billing`, `clients`, `logs` adapters.
3. Implement audited impersonation: a `POST /api/platform/console/impersonations`
   endpoint that issues a scoped read-only session and logs
   `impersonation_start`/`impersonation_end`.
4. Decide production hosting (own Railway service vs Cloudflare Pages
   in front of the SaaS API).
5. Add a Playwright smoke that drives both apps together (login →
   dashboard → property deep-link → logout).
