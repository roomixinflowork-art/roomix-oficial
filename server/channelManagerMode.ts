export const CHANNEL_MANAGER_MODES = ["disabled", "mock", "api"] as const;

export type ChannelManagerMode = (typeof CHANNEL_MANAGER_MODES)[number];

const isChannelManagerMode = (value: string): value is ChannelManagerMode =>
  (CHANNEL_MANAGER_MODES as readonly string[]).includes(value);

export const readChannelManagerMode = (
  env: NodeJS.ProcessEnv = process.env,
): ChannelManagerMode => {
  const configured = String(env.CHANNEL_MANAGER_MODE || "").trim().toLowerCase();
  if (isChannelManagerMode(configured)) return configured;
  if (!configured && env.NODE_ENV !== "production") return "mock";
  return "disabled";
};

export const isChannelManagerDisabled = (
  env: NodeJS.ProcessEnv = process.env,
) => readChannelManagerMode(env) === "disabled";
