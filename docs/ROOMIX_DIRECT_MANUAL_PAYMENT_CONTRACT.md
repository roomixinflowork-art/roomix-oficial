# Roomix Direct Manual Payment Contract

Status: planned contract, not public booking, not gateway integration.

The public Roomix Direct booking flow is still blocked. When that flow is enabled, reservations created without an integrated gateway must enter the SaaS as manual pre-reservations with property-scoped data only.

## Reservation fields

- `origin`: `roomix_direct`
- `status`: `pending` or future `awaiting_payment`
- `paymentStatus`: `manual_pending`
- `paymentDueAt`: derived from the Roomix Direct manual payment deadline for the property
- `depositPercent`: copied from the Roomix Direct payment settings
- `manualPaymentMethod`: `pix`, `bank_transfer`, `deposit`, `pay_at_property`, `external_link`, or `card_present`
- `cancellationReason`: `payment_timeout` when expired for lack of payment

## Operational rules

- No PAN, CVV, or card storage.
- No Mercado Pago, InfinitePay, or gateway call in this phase.
- Manual confirmation of payment must require an authorized SaaS user.
- Expiration must be property-scoped and must not use frontend-provided `tenantId` or `organizationId`.
- Future event name for automation/email: `reservation_cancelled_payment_timeout`.

## Reporting hooks

Future reports should be able to filter by:

- `origin = roomix_direct`
- `paymentStatus = manual_pending`
- `cancellationReason = payment_timeout`
- cancellation date
- expected amount

