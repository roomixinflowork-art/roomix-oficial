# Deploy — Roomix Platform Console

> Status: pre-deploy. Apps run locally; production rollout is gated by
> the checklist at the bottom of this doc. **Não fazer deploy sem
> autorização explícita do operador.**

The Roomix Platform Console (`roomix-platform-console/`) is a small
Vite + React app that runs on its own deploy unit (separate from the
Roomix SaaS). This doc explains how to take it from local to a hosted
URL safely.

## 1. Architecture

```
  Browser (operator)
        │
        │  HTTPS
        ▼
  console.roomix.com.br             ← Platform Console (static SPA)
        │
        │  /api/*    (CORS allowed OR same-domain proxy)
        ▼
  roomix.com.br/api  OR  api.roomix.com.br
        │                                     ← Roomix SaaS API
        ▼
  SQLite/Postgres + Channel Manager bridge
```

Two valid hosting layouts:

| # | Layout | Auth cookies | Notes |
|---|---|---|---|
| A | `console.roomix.com.br` (Console) + `roomix.com.br/api` (SaaS API) | First-party if cookie `Domain=.roomix.com.br` | Cleanest. Needs `Set-Cookie` on the SaaS to use that Domain attribute. |
| B | `console.roomix.com.br` reverse-proxies `/api/*` to the SaaS at `api.roomix.com.br` | First-party (browser sees same origin as Console) | Same trick the local Vite proxy uses. Add a Cloudflare Worker / Nginx in front. |
| C | Console on a totally separate domain, SaaS on `roomix.com.br` | Requires CORS + `SameSite=None; Secure` cookies | Less ideal. Avoid if possible. |

**Recommended: Layout A.** Operator already owns the domain; only
needs DNS + a static host (Cloudflare Pages, Netlify, Railway static)
and a cookie attribute change on the SaaS.

## 2. Required environment variables

### Console build environment

| Var | Required? | Example | Notes |
|---|---|---|---|
| `VITE_ROOMIX_API_BASE` | YES (dev) | `http://localhost:3000` | Used ONLY by the Vite dev server proxy. **Not bundled into production assets** — production uses same-origin requests. |
| `VITE_PLATFORM_CONSOLE_ENV` | optional | `production` / `staging` | Reserved for future build-time toggles; safe to leave unset. |

> **Never** put service tokens, JWT signing secrets, or DB URLs in
> `VITE_*` variables — they end up in the bundle. The Console only
> ever talks to the SaaS via the operator's own session cookie.

### SaaS environment additions (production)

| Var | Required? | Example | Notes |
|---|---|---|---|
| `FRONTEND_ORIGIN` | YES | `https://console.roomix.com.br` | Used by `csrfProtection()` to whitelist mutations from the Console. |
| `AUTH_COOKIE_DOMAIN` | recommended | `.roomix.com.br` | If empty, cookie is bound to the SaaS host only — won't be visible to the Console in Layout A. |
| `AUTH_COOKIE_SAMESITE` | optional | `lax` | Default is fine. |
| `AUTH_COOKIE_SECURE` | YES (prod) | `true` | Force HTTPS-only cookie. |

## 3. Build commands

```bash
# Console
cd roomix-platform-console
npm ci
npm run lint        # tsc --noEmit
npm run build       # tsc --noEmit + vite build → dist/
npm run smoke       # build smoke: no production hostname in bundle
```

`dist/` is fully static and can be uploaded to any CDN/static host.

## 4. CORS / reverse-proxy notes (Layout B)

If the Console and SaaS live on **different origins** in production,
add the following to the SaaS Express stack BEFORE
`csrfProtection(...)`:

```ts
app.use(cors({
  origin: process.env.FRONTEND_ORIGIN, // exact match, no wildcard
  credentials: true,
}));
```

…and configure the cookie:

```ts
res.setHeader("Set-Cookie", buildSessionCookie(token, {
  domain: ".roomix.com.br",
  secure: true,
  sameSite: "lax",
}));
```

For a reverse-proxy approach (Cloudflare Worker / Nginx in front of
the Console host), route `/api/*` → SaaS upstream and let the Worker
rewrite `Origin` headers exactly like `roomix-platform-console/vite.config.ts`
does in dev. No CORS needed because the browser sees same-origin.

## 5. Pre-launch checklist

Mark every box BEFORE pointing DNS:

- [ ] `npm run lint` clean in both projects.
- [ ] `npm run build` clean in both.
- [ ] `npm run platform:console:test` passes (401/403/200 against /api/platform/console/overview).
- [ ] `npm run smoke` in `roomix-platform-console` passes (no production hostname in bundle).
- [ ] `FRONTEND_ORIGIN` set to the actual Console host in SaaS env.
- [ ] Cookie domain validated (HttpOnly + Secure + SameSite=Lax) — login on Console persists across reload.
- [ ] CSRF middleware accepts only the Console origin (no `*`, no localhost).
- [ ] Rate limiter validated against `/api/auth/login` and `/api/platform/auth/first-access`.
- [ ] At least 2 superadmin invites pre-created via `npm run console:account -- invite <email>`.
- [ ] Smoke: invited operator can claim via "Primeiro acesso".
- [ ] Smoke: non-superadmin sees `<DeniedScreen />` and the SaaS responds 403.
- [ ] Channel Manager mode confirmed **homologation** or **off**.
- [ ] OTA real confirmed **off**.
- [ ] Gateway production confirmed **off**.
- [ ] FNRH production confirmed **off**.
- [ ] Audit logs flowing (`platform_console.*` actions appear in `audit_logs`).
- [ ] Backups of the SaaS DB recent (≤24 h).
- [ ] Rollback plan: how to revert DNS and revoke superadmin sessions if needed.

## 6. Day-2 operations

- **Create superadmin (bootstrap):** `npm run console:account -- invite <email>` on the SaaS box, then the operator claims via Console UI.
- **Add operator (after bootstrap):** in the Console, Configurações Internas → Equipe Roomix → Convidar funcionário.
- **Disable operator:** `npm run console:account -- disable <email>` on the SaaS box (revokes existing sessions on next session check).
- **Inspect:** `npm run console:account -- list` to see all active superadmins.
- **Rotate sessions globally:** bump `session_version` on the affected user rows or call the existing session-revoke utilities.

## 7. Known gaps to close before "GA"

- Channel Manager bridge endpoints (`cmTable`, `cmFeed`) — currently flagged `unavailable[]`.
- FNRH, billing, agents, logs runtime — same.
- Audited impersonation handshake instead of plain deep-link (today the Console opens the SaaS with `?propertyId=<id>` only; SaaS banner work is TBD).
- Playwright e2e covering: login → first-access → invite teammate → claim → deep-link → logout.

## 8. Domain change rollback

If something goes wrong post-deploy:

1. Flip DNS for the Console host back to a maintenance page (Cloudflare flag is fastest).
2. On the SaaS, run `npm run console:account -- disable <email>` for every operator created during the bad window.
3. Revoke active sessions: `UPDATE users SET session_version = session_version + 1` (forces re-login for all operators).
4. Investigate audit logs in `audit_logs` filtered by `platform_console.*`.
