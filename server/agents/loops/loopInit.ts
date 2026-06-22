// Roomix Agent Operational Loops — startup initialization.
// Registers the real executors and seeds the default loop definitions.
// Safe to call repeatedly (idempotent). Never throws into the boot path.

import { registerAllLoopExecutors } from "./loopExecutors.ts";
import { getAgentLoopStore } from "./loopRepository.ts";
import { OPERATIONAL_LOOP_SEEDS } from "./loopSeeds.ts";

let executorsRegistered = false;

export const ensureLoopExecutorsRegistered = () => {
  if (executorsRegistered) return;
  executorsRegistered = true;
  registerAllLoopExecutors();
};

export const initAgentLoops = async (): Promise<void> => {
  ensureLoopExecutorsRegistered();
  try {
    await getAgentLoopStore().ensureSeeds(OPERATIONAL_LOOP_SEEDS);
  } catch (error) {
    // Agent loop tables may not exist yet (pre-migration). Degrade silently;
    // the seeds will be applied on the next boot after migration.
    // eslint-disable-next-line no-console
    console.warn("[agent-loops] seed deferred:", error instanceof Error ? error.message : "unknown");
  }
};
