# Roomix Channel Manager Integration

## Authentication & Headers
The SaaS backend communicates with the Channel Manager using specific headers (No Bearer Token):
- `x-roomix-service-token`: `<CHANNEL_MANAGER_SERVICE_TOKEN>`
- `x-roomix-tenant-id`: Distributed tenant identifier.
- `x-roomix-workspace-id`: Distributed workspace identifier.
- `x-roomix-actor-id`: `roomix-saas`
- `x-roomix-permissions`: Action-specific permissions (e.g., `admin`, `view`, `direct_reservation`).

## API Endpoints (Audited Contract)
- **Provisioning**: 
  - `POST /api/internal/roomix/workspaces/provision`
  - `POST /api/internal/roomix/properties/provision`
- **Summary & Data**:
  - `GET /api/internal/roomix/properties/:id/summary`
  - `GET /api/internal/roomix/properties/:id/readiness`
  - `GET /api/internal/roomix/properties/:id/mapping-summary`
- **Operations**:
  - `POST /api/internal/roomix/properties/:id/health-check` (Health monitoring)
- **Direct Reservations**:
  - `POST /api/internal/roomix/direct-reservations/created`
- **Session**:
  - `POST /api/internal/roomix/sessions/channel-manager` (Response field: `url`)
