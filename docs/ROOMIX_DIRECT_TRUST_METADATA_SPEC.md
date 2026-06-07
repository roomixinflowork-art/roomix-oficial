# Spec: Roomix Direct — Trust & Commercial Metadata Layer

> Status: **IMPLEMENTED — built, tested, reviewed & visually verified. Ready for commit (preview-gated; no deploy).**
> Note: review added `toPublicPreviewSettings()` (server-side projection) to fulfill §7 — the injected preview payload now omits `linkIntegration` + paymentConfig secrets.
> Workflow: `/spec → /plan → /build → /test → /review → /ship`
> Priority: **P1** (conversion/experience). P0 only if an isolation/leak/payment/reservation risk is found.
> Author: Roomix engineering (spec-driven)

---

## 1. Objective

Add a configurable **visual & commercial metadata layer** to the Roomix Direct booking engine to raise guest trust, clarity and conversion on the property page, using **only real, per-property data** and preserving strict tenant/property isolation.

Deliver, configurable per property by the manager (Console) and rendered on the public template:

1. Property **badges / seals** (incl. dynamic **star rating**).
2. **Highlighted amenities** with consistent icons (top strip, 8–12 max).
3. Accepted **payment methods** with brand icons/flags + pre-authorization note.
4. **House rules** with icons (check-in/out, cancellation, children, pets, smoking, quiet hours…).
5. **Photo gallery** with photo count and a "ver todas as fotos" action (lightbox).
6. A lateral **trust panel** (review summary *if real data exists*, location + "ver no mapa", payment methods, short policy).

**Who is the user?** Two personas: (a) the **property manager** configuring metadata in the Console; (b) the **guest** viewing the Roomix Direct page.

**What success looks like:** A property with metadata configured shows a polished, Booking-class-of-clarity (but visually original) page; a property with nothing configured degrades cleanly (no invented stars/reviews/cards). All backend-sourced, tenant-isolated.

### Explicit non-goals / what we adapt vs. avoid
- **Adapted from competitor analysis (concepts only):** trust badges, star rating, amenity strip, payment-method icons, house-rule cards, gallery count + "see more", lateral trust/location panel.
- **Avoided for legal/brand/copyright reasons:** no Booking layout/text/marks; **no proprietary seal names** ("Genius", "Travel Proud", etc.) presented as Roomix seals — only generic Roomix or owner-custom badges. No scraped data. No fake reviews.

---

## 2. Background — current-state audit (source of truth)

| Area | Finding | Reference |
|---|---|---|
| Public page | SPA template `motor 1 classico/src/App.tsx`; served **only** via auth-gated preview `GET /booking-engine/preview/:propertyId` & `/booking-engine/templates/:templateId`. **Real public publishing is intentionally blocked.** | `server.ts:10574-10648`; `bookingEngineRepository.ts` saveSettings forces `published→ready_to_publish` |
| Config injection | Server builds `buildRoomixDirectPreviewConfig()` → injected as `window.ROOMIX_DIRECT_PREVIEW_CONFIG`; template reads it via `useRoomixPreviewConfig()`. | `motor 1 classico/src/App.tsx:434` |
| Storage | **Monolithic JSONB**: all display config in `booking_engine_settings.settings_json` (one row per `property_id`). Sub-objects: `appearance, linkIntegration, content, roomsDisplay[], amenities[], gallery[], salesRules, taxes, paymentConfig, policies, languages`. | `server/db/migrations/postgres/014_booking_engine_settings.sql`; `bookingEngineRepository.ts:223-241` |
| Stars | **Hardcoded** 5 stars, no data source. | `motor 1 classico/src/App.tsx:1059-1061` |
| Badges | Do not exist (no field, no render). | — |
| Amenities | Exist as `amenities[]` ({id,name,icon,category,enabled,scope}); rendered with lucide icons (property scope only). No "highlighted/top" concept. | `App.tsx:703-727`, `getAmenityIcon` `:323-339` |
| Payment methods | `paymentConfig` coarse booleans (pixManual, bankTransfer, payAtProperty, cardAtProperty, externalPaymentLink) rendered as **plain text tags, no icons**; no per-flag (visa/master/amex/elo) display config. | `App.tsx:884-890` |
| House rules | `policies.houseRules[]` (string list) + `checkInTime/checkOutTime/petPolicy`; public page shows only check-in/out + first rule + pet. No per-rule icon model. | `App.tsx:1014-1142` |
| Gallery | `gallery[]` images by section; public capped at 6 (`slice(0,6)`), **no count badge, no "see more"/lightbox**. | `App.tsx:306-312, 684-701` |
| Reviews | **No table, no data.** | — |
| Location/geo | Properties have address fields (street/city/state/country/postal_code) but **no latitude/longitude**. Location panel shows address + static image only. | migration `024_property_address_fields`; `App.tsx:1144-1157` |
| Isolation | **No Postgres RLS** (planned: `docs/POSTGRES_RLS_PLAN.md`). Enforced via route middleware `requireDbPropertyAccess` + `requireDbPermission`, repo `getPropertyRow(context, propertyId)`, explicit `WHERE tenant_id/property_id`, IDs always taken from validated row never client input. | `guestReservationRepository.ts:604-833`; `server.ts:7798-7872` |
| Admin | `BookingEngineAdminView.tsx` tab UI; `SectionShell`+`SaveBar`; per-section dirty tracking; saves via `PATCH …/booking-engine/settings/:section` (allowlist `server.ts:~7827`); arrays replaced, objects shallow-merged; `sanitizeClientPayload` strips scope fields. | `BookingEngineAdminView.tsx`, `bookingEngineRepository.ts:615-657` |

---

## 3. Architecture decision (KEY — needs sign-off)

**Recommended: extend the existing `booking_engine_settings` JSONB**, adding new sub-sections rather than creating normalized tables.

Rationale (matches the prompt's "menor impacto seguro possível" and "criar **ou adaptar**"):
- The entire booking-engine display layer already lives in `settings_json`; new fields need **no migration** (JSONB is schemaless) and **no new repositories/endpoints** — they ride the existing `PATCH :section` API and `getPropertyRow`-gated reads.
- Smallest blast radius; no destructive `db push`; fully backward-compatible (absent keys → safe defaults); preserves isolation automatically (settings are property-keyed and route-gated).
- Normalized tables (property_badges, payment_methods, house_rules, …) are the alternative; they add 4–7 migrations × 2 dialects, new repos, new routes, and new isolation surface for marginal benefit at this stage.

New JSONB sub-sections (additive):
- `badges: BadgeConfig` — `{ starRating?: 0–5, showStarRating?: bool, directBestPrice?: {enabled,label,note?}, seals: Seal[] }` where `Seal = { id, type, label, iconKey, color?, enabled, sortOrder }`, `type ∈ {sustainable, accessible, family_friendly, pet_friendly, breakfast_included, parking_available, lgbtq_friendly, quality, custom}`.
- `paymentMethods: PaymentMethodDisplay[]` — `{ method, enabled, label?, iconKey, requiresPreAuthorization?, notes?, sortOrder }`, `method ∈ {visa, mastercard, amex, maestro, elo, pix, cash, bank_transfer, debit_card, credit_card, onsite_payment}`. (Display-only; **does not touch** the payment gateway.)
- `houseRulesV2: HouseRule[]` — `{ ruleKey, title, description?, iconKey, enabled, sortOrder }`, keys per prompt (check_in_time, check_out_time, cancellation_policy, children_policy, pets_policy, smoking_policy, quiet_hours, …). Back-compat: keep legacy `policies.houseRules[]`; new structured list is preferred when present.
- `amenities[]` gains `highlighted?: bool` + `sortOrder?` (extends existing object; top strip = highlighted, max 12).
- `gallery` rendering: no schema change — template shows real count + "ver todas" lightbox over existing `gallery[]`.
- `trustPanel: { reviewsMode: 'hidden'|'coming_soon'|'real', location: { showMap, mapLinkMode } }` — reviews default `coming_soon`/`hidden` since no real data; location uses address-based external maps link (no API key, no new dependency).

**Open for sign-off:** approve JSONB-extend (recommended) vs. normalized tables.

---

## 4. Scope

### In scope
- Backend: extend `BookingEngineSettings` types (server + client), `defaultSettings()`, `sanitizeClientPayload`/section allowlist, and `buildRoomixDirectPreviewConfig()` to pass new fields to the template. No DB migration if JSONB-extend approved.
- Console: new/extended admin sections — **Badges & classificação**, **Pagamentos** (per-flag display), **Políticas/Regras** (structured rules), **Comodidades** (highlight toggles + order), gallery already covered.
- Public template (`motor 1 classico/src/App.tsx` + CSS): render badges, dynamic stars, payment icons + pre-auth note, structured house-rule cards, highlighted-amenity strip, gallery count + "ver todas" lightbox, lateral trust panel, mobile excellence.
- Tests: scope smoke tests + isolation + the 10 scenarios in §8; build + typecheck + git diff --check + secret scan.

### Out of scope (per prompt)
- Real public publication / deploy without authorization (publishing stays preview-gated).
- Real reviews ingestion (no source); inventing reviews/ratings.
- Activating/altering any payment gateway, real charge flow, OTA, or FNRH production.
- New external map/3rd-party dependency requiring keys.
- Copying Booking layout/text/marks or third-party seal names.

---

## 5. Tech stack & commands

- React 19 + Vite 6 + Express 4 + TypeScript 5.8; Tailwind v4; `lucide-react` icons; dual SQLite/Postgres.
- **Build:** `npm run build` (`build:app` + `build:direct:templates`)
- **Typecheck/lint:** `npm run lint` (`tsc --noEmit`)
- **Dev server:** `npm run dev` (`tsx server.ts`)
- **Scope tests (new):** `npm run booking:trust:test` (to add) — a `scripts/booking-trust-metadata-smoke.ts`
- **Regression:** `npm test` (security + channel-manager-intake + platform console + approvals), plus `npm run db:test`, `npm run branding:test`, relevant `agent:*` smokes.
- **Visual:** preview_* tools against `npm run dev` preview route.

---

## 6. Code style & conventions

- Mirror existing repo idioms: dual `createSqlite*Store`/`createPostgres*Store` only if a repo is touched (not needed for JSONB-extend). Section objects shallow-merged, arrays replaced.
- Admin UI: reuse `SectionShell`, `SaveBar`, `TextField/NumberField/ToggleField/SelectField/ColorField`, semantic Tailwind tokens (`text-text-main`, `border-border-subtle`, `bg-surface-muted`, `rounded-lg`). Icons via the existing lucide `iconComponents` registry with `Sparkles` fallback.
- Public template: keep `motor/react` animation idiom, `villa-*` CSS variables driven by `appearance.*`; icons via `getAmenityIcon`-style name→component maps; no emojis where the icon library is used.
- Backend is source of truth: never infer permissions/flags in the frontend; never expose internal IDs/secrets in the public payload.

---

## 7. Tenant/property isolation (mandatory)

- All reads/writes flow through the **existing** property-scoped path: route `requireDbPropertyAccess` + `requireDbPermission('settings:read'|'settings:write')` → `getBookingEngineStore().get/updateSection(propertyId)` (settings row is property-keyed).
- Public preview payload built by `buildRoomixDirectPreviewConfig(propertyId)` after the same property-access check; it must include **only** display fields (no tenant_id/org_id/internal ids/secrets).
- No cross-property reads; no client-provided propertyId trusted beyond the route param that middleware validates.
- Regression: extend an isolation smoke to assert property A cannot read/write property B's badges/payments/rules; assert public payload omits sensitive keys.

---

## 8. Testing strategy

Framework: repo `tsx` smoke scripts (no jest). New `scripts/booking-trust-metadata-smoke.ts` + assertions added to existing isolation smoke. Required scenarios:

1. Property with **all** metadata configured → preview config carries badges/stars/payments/rules/highlighted amenities; template renders each.
2. Property **without reviews** → no invented rating; panel hidden or "em breve".
3. Property **without payment methods** → no auto cards; section omitted.
4. Property with **few photos** → clean fallback, no broken "see more".
5. Property with **many photos** → count badge + "ver todas" lightbox.
6. **Mobile** → amenity strip legible (wrap/scroll), CTA visible, panel reflows, rules/payment readable.
7. **Cross-property access attempt** → forbidden (isolation).
8. **"Melhor preço direto" badge OFF** → not rendered.
9. Payment methods **with and without** pre-authorization → note shown only when required.
10. **Partially filled** house rules → only enabled rules render, ordered.

Plus: `npm run lint`, `npm run build`, `git diff --check`, basic secret scan, `npm test` regression, visual validation in browser.

---

## 9. Boundaries

- **Always:** preserve tenant/property isolation; backend as source of truth; run scope + regression tests; validate UI in browser; real data only; reversible/backward-compatible changes; per-section save semantics.
- **Ask first:** any DB migration (if normalized-tables path chosen); adding any dependency; enabling real publication; any change near payment gateway/OTA/FNRH.
- **Never:** `git add .`; commit/expose secrets/.env/DATABASE_URL/dumps/logs; invent reviews/stars/payment methods; use third-party seal names as Roomix seals; touch real channels/gateway/OTA/FNRH production; deploy without authorization; destructive `db push`/data deletion.

---

## 10. Success criteria

- [ ] Manager can configure badges (incl. star rating), payment-method display (+ pre-auth), structured house rules, and highlighted amenities per property in the Console, with per-section save.
- [ ] Public template renders all of the above from the injected config, with icons, and degrades cleanly when unset (scenarios 2–5,8–10).
- [ ] Gallery shows real photo count + working "ver todas" lightbox.
- [ ] Lateral trust panel shows real location (+ external map link) and payment methods; reviews only if real (none today → neutral/hidden).
- [ ] Mobile layout excellent (scenario 6).
- [ ] Isolation preserved & asserted (scenario 7); public payload free of sensitive fields.
- [ ] `tsc --noEmit` clean; `npm run build` ok; scope smoke + regression green; no secrets in diff; no `git add .`.
- [ ] Final report delivered per prompt §H.

---

## 11. Decisions (locked 2026-06-06)

1. **Storage architecture:** ✅ **JSONB-extend.** Add sub-sections to `booking_engine_settings.settings_json`. **No DB migration** is created in this gate.
2. **Location/map:** ✅ **Address-based external maps link** (no API key, no new dependency, no geo migration).
3. **Reviews empty state:** ✅ **Hide** the reviews panel entirely until real review data exists. Star rating remains separately configurable as a **property classification** (not a review score).
4. **Publication:** ✅ **Stays preview-gated.** No live public publishing in this gate.
