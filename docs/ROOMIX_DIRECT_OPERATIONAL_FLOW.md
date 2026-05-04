# Roomix Direct Operational Flow

Roomix Direct is the native Roomix booking channel. It is not an OTA and does not collect external credentials, listing IDs, OTPs, or OTA sync windows.

## Availability Source

The PMS backend is the source of truth for availability:

- confirmed, pending, pre-check-in, checked-in, in-stay, and blocked reservations can hold availability;
- cancelled, no-show, and checked-out reservations do not block future dates;
- dirty, blocked, inactive, or out-of-order units are not offered in Roomix Direct;
- rate calendar data controls price, minimum nights, stop sell, and missing-rate states;
- overbooking is blocked by the reservation repository before a reservation is saved.

Agents and AI may only observe, explain, and recommend. They never block availability, create reservations, alter rates, or publish the engine.

## Internal Endpoints

Current internal/preview endpoints:

- `GET /api/properties/:propertyId/roomix-direct/availability`
- `POST /api/properties/:propertyId/roomix-direct/reservations`
- `GET /api/properties/:propertyId/roomix-direct/notifications`

All routes require an authenticated session and property access. The frontend does not send tenant or organization identifiers; the backend derives scope from the authenticated context.

## Reservation Flow

When a Roomix Direct reservation is created in the internal flow:

1. the backend recalculates availability for the property and date range;
2. the selected unit must still be available;
3. a PMS guest and reservation are created with `source = roomix_direct`;
4. manual payment settings can place the reservation in `manual_pending`;
5. the reservation appears in the PMS reservation list and map data;
6. the selected unit/date range is blocked by the same PMS conflict rules;
7. an outbox payload is prepared for Channel Manager sync with `reservation.created` and `availability.blocked`;
8. a property-scoped internal notification is queued.

## Channel Manager Outbox

Roomix Direct blocks PMS availability immediately. Channel Manager synchronization is prepared through outbox payloads so external channels can be updated by their existing connectors. Roomix Direct does not call Booking, Airbnb, Expedia, Hostelworld, or other OTAs directly.

## Add-ons and POS

Roomix Direct can expose add-on labels configured in booking-engine sales rules. Real product stock/POS decrement is not implemented here. When POS/stock is active in a future step, add-ons must remain property-scoped and must not be sent to OTAs unless a connector explicitly supports that.

## Roomix Direct Operations Agent

The planned `Roomix Direct Operations Agent` is observer-only. It can identify:

- room types without photos;
- missing rates;
- incomplete policies;
- dates without availability;
- pending manual payments;
- Channel Manager sync failures;
- add-ons without POS configuration;
- inconsistencies between PMS and Roomix Direct.

It must not create, cancel, publish, alter rates, block availability, or synchronize channels without explicit human approval.
