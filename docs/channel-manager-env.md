# Roomix Channel Manager Environment Variables

## Server-Side Configuration (SaaS Backend)

| Variable | Description | Example |
|----------|-------------|---------|
| `CHANNEL_MANAGER_BASE_URL` | API Base URL of the Channel Manager service. | `http://127.0.0.1:3333` |
| `CHANNEL_MANAGER_ADVANCED_PANEL_URL` | Web URL of the Channel Manager Advanced Panel (frontend). | `http://localhost:5173` |
| `CHANNEL_MANAGER_SERVICE_TOKEN` | Secure token for SaaS -> CM communication. | `cm_svc_long_random_string` |
| `CHANNEL_MANAGER_WEBHOOK_SECRET` | Secret to validate incoming webhooks from CM. | `wh_sec_long_random_string` |
| `CHANNEL_MANAGER_MODE` | `disabled`, `mock` or `api`. `disabled` blocks mock data, external calls, inbound webhooks and outbox delivery. | `disabled` in Production when missing; `mock` outside Production |
| `CHANNEL_MANAGER_TIMEOUT_MS` | Network timeout for CM API calls. | `10000` |

## Security Considerations
- **NEVER** prefix these with `VITE_`.
- These variables must **NOT** be included in the client bundle.
- Production must use `disabled` until the real bridge, credentials, callbacks and Staging validation are approved.
- `mock` is limited to local development and automated tests. It returns synthetic responses and must not be used in Production.
- `api` is the only network-enabled SaaS mode. Unsupported labels fail closed as `disabled`.
- In Cloud Run, these should be managed via Secrets Manager.
