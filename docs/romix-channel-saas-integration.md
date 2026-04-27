# Romix Channel SaaS Integration

## Overview
The Romix Channel screen is a native property distribution hub designed to provide a premium, operational view of the property's synchronization status with major OTAs (Booking.com, Airbnb, Expedia, Hostelworld).

## UI Components
- **Main Summary**: Displays General Status, Readiness Score, Mapped Units, Active Channels, Synced Calendar, and Recommended Next Action.
- **Channel Cards**: Individual cards for platform-specific health checks, sync times, and pending items.
- **Unit Mapping Table**: A detailed row-by-row breakdown of room types and their connection status across different channels.
- **Alerts Section**: Actionable critical and warning alerts for operational consistency.

## Service Layer (`src/services/romixChannelService.ts`)
The implementation uses a dedicated service layer prepared for API integration:
- `getRomixChannelSummary(propertyId)`: Returns high-level metrics.
- `getRomixChannelStatuses(propertyId)`: Returns individual channel connectivity data.
- `getRomixChannelMapping(propertyId)`: Returns unit-level mapping detail.
- `getRomixChannelAlerts(propertyId)`: Returns active warnings/errors.
- `runRomixChannelPreflight(propertyId)`: Trigger a diagnostic check.
- `testRomixChannelConnection(propertyId, channelId)`: Verify specific channel path.
- `requestRomixChannelAdvancedSession(propertyId)`: Request elevated access for deep configuration.

## Mock Identification
The current implementation uses `romixChannelService` with static mock data. To connect to a real backend:
1. Replace mock returns with `fetch` or `axios` calls to the Roomix API endpoints.
2. Ensure `propertyId` is correctly passed from the context.
3. Update specific state hooks when API responses arrive.

## Security & Privacy
- **No Secrets**: Credentials and secrets must NEVER be exposed in the frontend.
- **Read-Only Status**: This screen is intended for status monitoring. Configuration changes (like password updates) should be handled via secure, restricted admin flows or via the requested "Advanced Session".
- **Auditable Actions**: All diagnostic runs and configuration requests should be logged via the Roomix Audit system.

## Future Roadmap
- Direct mapping editing (if permitted by user role).
- Real-time sync logs.
- Automated credential rotation reminders.
