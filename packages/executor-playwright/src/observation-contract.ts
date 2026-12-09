import { contract } from "@journey-mesh/plugin";
import type { PlaywrightExecutionObserver } from "./observers/contracts.js";

/**
 * The observation contract the Playwright executor publishes. Executor observers that declare it
 * are attached to Playwright executions; the host compares the ids before allocating resources.
 * Version 2: `transition-ready` carries the separated TransitionPlanOperation and omits `locator`
 * and `expectedMatchCount` when the transition declares no `observation`.
 */
export const playwrightObservationContract = contract<PlaywrightExecutionObserver>("@journey-mesh/playwright-observation/v2");
