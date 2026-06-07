# Implementation Plan: Roomix Direct — Trust & Commercial Metadata

> Companion to `docs/ROOMIX_DIRECT_TRUST_METADATA_SPEC.md` (approved). Workflow phase: **/plan**.

## Overview

Add configurable trust/commercial metadata (badges + star rating, payment-method display, structured house rules, highlighted amenities, gallery count + lightbox, lateral trust panel) to the Roomix Direct engine. Stored as additive sub-sections of the existing `booking_engine_settings.settings_json` JSONB (no migration). Rendered on the public template `motor 1 classico/src/App.tsx` from the already-injected `config.settings`. Configured in `BookingEngineAdminView.tsx` via the existing `PATCH …/settings/:section` API. Tenant isolation unchanged (property-keyed settings, route-gated).

## Architecture decisions (locked)

- **JSONB-extend, zero migration.** New keys: `badges`, `paymentMethods[]`, `houseRulesV2[]`, `trustPanel`; extend `amenities[]` items with `highlighted?`/`sortOrder?`.
- **Backend is source of truth** → add server-side normalization (clamp `starRating` 0–5, whitelist method/rule/badge enums, cap array lengths, coerce booleans) applied on write for the new sections.
- **Two type files + two allowlists kept in sync:** `src/services/bookingEngineService.ts`, `server/db/bookingEngineRepository.ts` (`VALID_SECTIONS`), `server.ts:7827` (`validSections`), `defaultSettings()`.
- **Icons, copyright-safe:** use generic `lucide-react` icons (CreditCard, QrCode, Banknote, Landmark, Leaf, Accessibility, PawPrint, …) + text labels. **No third-party brand SVGs/marks** bundled; no proprietary seal names.
- **Reviews hidden** until real data; **location** = address + external maps-search link (no key/dep).
- **Publishing stays preview-gated.** Verify via `/booking-engine/preview/:propertyId`.

## Dependency graph

```
T1 Contract (types + defaults + allowlists + normalization)   ← foundation
   ├── T2 Badges+stars (template + admin)
   ├── T3 Payment methods (template + admin)
   ├── T4 House rules v2 (template + admin)
   ├── T5 Highlighted amenities (template + admin)
   ├── T6 Gallery count + lightbox (template)
   └── T7 Trust panel: location/maps + payment summary, reviews hidden (template + admin)
T8 Tests: scope smoke (10 scenarios) + isolation assertions + hardening
T9 Regression + build + visual QA + /review + final report
```

## Task list

### Phase 1 — Contract foundation
- **T1** Add types/interfaces for `badges`, `paymentMethods`, `houseRulesV2`, `trustPanel`, and `amenities[].highlighted/sortOrder` to client+server `BookingEngineSettings`; add to `defaultSettings()`; add to both section allowlists; add `normalizeTrustSection()` server-side validation invoked from `updateSection`/`saveSettings`.
  - Acceptance: `tsc --noEmit` clean; PATCH of each new section persists & round-trips; unknown/invalid values normalized; absent keys default safely.
  - Verify: `npm run lint`; quick smoke get/patch/get.
  - Files: `src/services/bookingEngineService.ts`, `server/db/bookingEngineRepository.ts`, `server.ts`. Scope: M.

### Checkpoint A: `tsc` clean, settings round-trip works.

### Phase 2 — Public template rendering (verify each in preview)
- **T2** Badges row + dynamic star rating in template header/hero (from `settings.badges`); "melhor preço direto" only if enabled.
  - Files: `motor 1 classico/src/App.tsx`, `motor 1 classico/src/*.css`. Scope: M.
- **T3** Payment-method icons + labels + pre-auth note (from `settings.paymentMethods`); replace plain text tags; omit section if none.
  - Files: template + css. Scope: M.
- **T4** Structured house-rule cards with icons (from `settings.houseRulesV2`, fallback legacy `policies`); only enabled, ordered; highlight check-in/out.
  - Files: template + css. Scope: M.
- **T5** Highlighted-amenity strip (≤12) from `amenities[].highlighted`; mobile wrap/scroll; full list below.
  - Files: template + css. Scope: S–M.
- **T6** Gallery: real photo count badge + "ver todas as fotos" lightbox/modal; lazy load; safe fallback for few/broken images; alt text from real data.
  - Files: template + css. Scope: M.
- **T7** Lateral trust panel: real location + "ver no mapa" external link + payment summary + short policy; **reviews hidden** when no real data; mobile reflow / sticky CTA.
  - Files: template + css. Scope: M.

### Checkpoint B: `npm run build` ok; preview renders all configured metadata + degrades cleanly.

### Phase 3 — Admin configuration (verify save→preview round-trip)
- **T2a/T3a/T4a/T5a/T7a** are folded into T2–T7 (each builds its admin section alongside the template render): new "Selos & Classificação" tab (badges/stars), extend "Pagamentos" (per-method display), restructure "Políticas" rules editor, add highlight toggles+order to "Comodidades", add trust-panel toggles. Reuse `SectionShell`/`SaveBar`/field components.

### Phase 4 — Tests & hardening
- **T8** `scripts/booking-trust-metadata-smoke.ts` covering the 10 scenarios; isolation assertions (A↮B on new sections; public payload omits scope/secret keys); add `booking:trust:test` npm script; wire into `npm test` if appropriate.
  - Verify: new smoke green; `npm test` regression green; `npm run db:test`.
  - Scope: M.

### Phase 5 — Review, QA, report
- **T9** Browser visual QA (preview, desktop+mobile, scenarios 1–10) via preview tools; `/review` (code-review-and-quality + security + tenant-isolation lenses, via agents); `git diff --check` + secret scan; assemble final report (prompt §H); confirm no `git add .`, no secrets, no real channel/OTA/gateway/FNRH touched.

## Risks & mitigations
| Risk | Impact | Mitigation |
|---|---|---|
| Full `settings` (incl. pixKey/bankDetails) already injected into preview HTML | Med (pre-existing) | Don't add secrets to new sections; flag for the future public-publish gate; preview is auth-gated |
| Template (`motor 1 classico`) may not import lucide | Low | Verify in T2; if absent, use its existing icon approach / inline SVG paths (no brand marks) |
| Two allowlists drift | Med | T1 updates both; smoke test PATCHes every new section |
| Brand-logo copyright | Med | Generic icons + text only; documented |
| Large files (App.tsx, AdminView 2.6k lines) | Low | Targeted edits, read regions before editing |
| `npm run build` builds template separately (`build:direct:templates`) | Med | Run full build at Checkpoint B |

## Open questions
- None blocking (4 decisions locked in spec §11).
