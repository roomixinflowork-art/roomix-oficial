# Branding and Property Sidebar

## Scope

This layer makes the active property's brand visible in the Roomix sidebar without changing the Roomix palette, light/dark themes or product identity.

The implementation is intentionally small:

- property display name continues to use `properties.name`
- sidebar logo is stored in `properties.brand_logo_url`
- fallback accent is stored in `properties.brand_color`
- no object storage provider, CDN or external upload service is introduced

## Data Model

`properties.brand_logo_url`

- optional
- accepts HTTPS image URLs or small image data URLs
- rejects unsafe schemes such as `javascript:`
- used only for visual branding

`properties.brand_color`

- optional
- hex color fallback for the monogram
- does not replace Roomix global theme tokens
- mirrors the property accent selected in the Marca tab

## API

`PATCH /api/properties/:propertyId`

Used by Configuracao da Propriedade to persist the active property's identity and branding.

Controls:

- `requireDbPropertyAccess`
- `settings:write`
- tenant, organization and workspace are derived server-side
- client-supplied tenant or organization scope is not trusted

## Sidebar Rules

When an active property has a logo:

- render the property logo
- preserve aspect ratio with `object-fit: contain`
- cap the visual size inside the sidebar mark
- fall back to initials if the image fails to load

When the active property has no logo:

- render a property monogram based on the active property name
- use the property accent as the monogram background
- keep text readable against light accents

When no property brand is available:

- keep Roomix as the safe fallback label

## Validation Checklist

- save a logo/name on Alpha
- sidebar updates without logout
- refresh keeps the Alpha brand
- switch to Beta and confirm Beta does not inherit Alpha logo/name
- viewer cannot update branding
- owner/admin cannot update another property
- broken logo uses monogram fallback
- no secrets, tokens, credentials or internal ids are displayed in the sidebar

## Staging Notes

This does not enable any real integrations:

- no Channel Manager changes
- no OTA activation
- no payment gateway activation
- no FNRH production activation
- no WhatsApp/e-mail send activation
