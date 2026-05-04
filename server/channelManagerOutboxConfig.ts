export const CHANNEL_MANAGER_OUTBOX_DEFAULT_MAX_ATTEMPTS = 10;

export const parseOutboxNumber = (value: unknown, fallback: number, min: number, max: number) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
};

export const readChannelManagerOutboxMaxAttempts = (
  env: NodeJS.ProcessEnv = process.env,
) =>
  parseOutboxNumber(
    env.CHANNEL_MANAGER_OUTBOX_MAX_ATTEMPTS,
    CHANNEL_MANAGER_OUTBOX_DEFAULT_MAX_ATTEMPTS,
    1,
    100,
  );
