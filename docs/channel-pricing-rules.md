# Channel Pricing Rules Contract

## Enforcement
Pricing rules are set in Roomix SaaS and pushed to the Channel Manager via the `PERCENTAGE_MARKUP` or `FIXED_MARKUP` models.

## Enum Values

### Rule Types
- `PERCENTAGE_MARKUP`: Increases/decreases price by a percentage.
- `FIXED_MARKUP`: Adds a fixed amount to the base price.
- `OVERRIDE`: Sets a specific price regardless of base price (Advanced).
- `NONE`: No rule applied.

### Rounding Modes
- `NONE`
- `NEAREST_1`
- `NEAREST_5`
- `NEAREST_10`
- `UP_1`
- `UP_5`
- `UP_10`

### Channel Codes
- `ROOMIX_DIRECT`
- `BOOKING`
- `AIRBNB`
- `EXPEDIA`
- `HOSTELWORLD`

## API Contract

### List Rules
`GET /api/internal/roomix/properties/:id/pricing-rules`

### Update Rule
`POST /api/internal/roomix/properties/:id/pricing-rules`

### Pricing Preview
`POST /api/internal/roomix/properties/:id/pricing-preview`
**Payload:**
```json
{
  "baseRate": 300,
  "channelCodes": ["ROOMIX_DIRECT", "BOOKING", "AIRBNB"]
}
```
