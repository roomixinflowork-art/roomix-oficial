# Roomix Payments - Product and Operational Flow

Last updated: 2026-05-03

This document explains how payments work inside the Roomix SaaS main product and Roomix Direct.
It is product/operations documentation only. It does not activate real gateways, public checkout, or production webhooks.

## 1. Financial Principle

Roomix does not receive, retain, split, or intermediate payment funds.

Payment money goes directly from the guest or payer to the property's own account in the connected gateway.
Roomix only:

- stores the property's gateway configuration securely;
- creates and tracks payment records;
- receives status updates from providers;
- updates operational and financial status in the PMS;
- helps the property organize billing and reconciliation.

The Channel Manager is not the owner of payment collection. Payment collection belongs to the Roomix PMS and Roomix Direct operational flow.

## 2. Payment Modes

### A. Manual Payment

Manual payment is available as the base mode for properties.

Supported operational methods:

- manual Pix;
- bank transfer;
- deposit;
- card paid in person at the property;
- external payment link;
- manual confirmation by an authorized collaborator.

Operational behavior:

- a reservation can stay in an awaiting-payment state;
- the property team confirms payment manually when proof or settlement is verified;
- the PMS records who confirmed the payment and when;
- cancellation for lack of payment is part of the manual-payment contract and should be handled by the future expiration worker.

Roomix must never collect or store full credit card data. PAN and CVV are out of scope and must not be captured.

### B. Integrated Gateway

Integrated gateways are available for plans that include the payment gateway module.

Initial providers:

- Mercado Pago;
- InfinitePay.

Future providers can be added through the same property-scoped contract.

Gateway behavior:

- each property connects its own provider account;
- payment links or checkout URLs are generated for that property's account;
- gateway webhooks update `PaymentRecord` status;
- Roomix does not touch the money;
- Roomix only tracks payment state and links it to reservations or manual charges.

## 3. Plans and Entitlements

Current product rules:

- Starter: manual payment only.
- Growth: manual payment only; gateways are blocked unless explicitly released.
- Evolution: integrated gateway module enabled.
- Enterprise: integrated gateway module enabled.
- Superadmin: can access diagnostics and audit views.

Frontend and backend must both enforce plan gating. The UI may show an upgrade state, but the backend remains the source of truth and returns `403 PAYMENT_GATEWAYS_NOT_ENABLED` when the property is not entitled.

## 4. Roomix Direct

Roomix Direct can create a `PaymentRecord` for a direct reservation.

Expected behavior:

- if the property has an active gateway, Roomix Direct can generate a safe payment link/flow;
- if no gateway is active, the reservation follows the manual-payment flow;
- direct reservations can stay pending payment until payment is confirmed or later expired;
- the current admin/backend contract is prepared for this flow.

Important current limitation:

- the public checkout is not implemented yet;
- no real public booking payment page is live;
- no card collection is implemented;
- no production gateway credential is connected by default.

## 5. OTAs

Reservations from external OTAs must not use automatic gateway collection through Roomix.

Examples:

- Booking;
- Airbnb;
- Expedia;
- Hostelworld;
- other OTA channels.

If code attempts to create an automatic gateway charge for an OTA reservation, the backend must block it with:

`OTA_PAYMENT_GATEWAY_BLOCKED`

Manual reconciliation or manual record keeping may exist according to PMS rules, but automatic gateway charging is for Roomix Direct and property-owned manual charges, not for OTA collection.

## 6. Security

Payment security rules:

- access tokens never go to the frontend;
- refresh tokens never go to the frontend;
- public keys and provider secrets are not exposed in UI responses;
- frontend receives only flags such as `hasAccessToken`, `hasRefreshToken`, `hasPublicKey`, and `hasSecrets`;
- secrets live in environment variables or encrypted backend storage;
- webhook processing is idempotent;
- duplicate external events must not process twice;
- duplicate external payment references must not create duplicate charges;
- provider payloads are sanitized before storage;
- logs and audit data must not contain provider secrets;
- no PAN/CVV capture;
- no unsafe manual card storage;
- no false OAuth flow for InfinitePay.

Mercado Pago OAuth should only be used when official credentials are configured.
InfinitePay uses safe manual property configuration unless an official API contract is available.

## 7. Payment States

Payment states used or expected by the contract:

- `pending`: gateway/manual payment has been created and is awaiting completion.
- `manual_pending`: reservation is awaiting manual payment confirmation.
- `approved` / `paid`: provider or staff confirmed successful payment.
- `rejected`: provider rejected payment.
- `cancelled`: payment or reservation was cancelled.
- `expired`: payment expired before completion.
- `failed`: provider or integration failed to complete the charge.
- `in_process`: provider is processing the payment.
- `in_mediation`: provider placed the payment in mediation/dispute-like handling.
- `payment_timeout`: cancellation reason for future expiration by lack of payment.

Reservation financial status and operational reservation status must remain separate.

## 8. Operational Flow

### Gateway Charge Flow

1. Authorized user or Roomix Direct flow requests a charge.
2. Backend validates session, property access, role, plan entitlement, and reservation origin.
3. Backend creates a property-scoped `PaymentRecord`.
4. Gateway provider returns a payment URL or safe local sandbox URL.
5. Payment remains `pending`.
6. Provider webhook arrives.
7. Backend validates/signs or ignores according to configured secret rules.
8. Backend maps provider status to Roomix payment status.
9. Backend updates the `PaymentRecord`.
10. If approved, reservation financial status is updated.
11. Duplicate webhook events are ignored/idempotent.

### Manual Payment Flow

1. Reservation is created with manual payment configuration.
2. Reservation can stay awaiting payment.
3. Authorized staff verifies payment outside Roomix.
4. Staff confirms payment manually in Roomix.
5. Reservation financial status changes to paid.
6. Future expiration worker can cancel unpaid reservations after the configured deadline.

### Duplicate Protection

The system must prevent:

- duplicate webhook processing by provider event id;
- duplicate charge creation by provider external reference;
- charge creation across the wrong property;
- token leakage through provider payloads or logs.

## 9. Pending Items

Remaining work before production activation:

- configure real Mercado Pago credentials;
- configure official InfinitePay API credentials/contract if required;
- validate real provider webhook signatures;
- activate real webhook endpoints in a controlled environment;
- implement the public Roomix Direct checkout;
- keep card collection out of scope unless a PCI-compliant architecture is designed;
- implement the worker for payment timeout expiration;
- validate PostgreSQL end to end when local port `5433` is available;
- complete production monitoring and operational runbooks before any rollout.

## 10. Product Boundaries

This payment module belongs to Roomix PMS and Roomix Direct.

It must not:

- become part of Channel Manager ownership;
- collect OTA payments automatically;
- store card PAN/CVV;
- expose credentials to frontend;
- act as a payment intermediary;
- imply that Roomix receives or holds funds.

Roomix organizes the payment operation. The property receives funds directly through its own connected provider account.
