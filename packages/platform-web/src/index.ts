import type {
  JourneyPlanOperation,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";

import { contract } from "@journey-mesh/plugin";

/** Executors and clients that both declare this contract can be combined. */
export const webClientContract = contract<WebJourneyClient>("@journey-mesh/platform-web/client/v1");

export type WebEntryTarget = Readonly<{
  kind: "url";
  url: string;
}>;

/**
 * A web client is a deterministic application binding. It owns no browser,
 * execution, session, lifecycle, cache, callback, or mutable collection.
 */
export type WebJourneyClient = Readonly<{
  name: string;
  version?: string;
  /** DOM attributes identifying a surface and its nearest enclosing physical scope. */
  instanceAttributes?: Readonly<{ surface: string; scope: string }>;
  resolveEntry(operation: JourneyPlanOperation): WebEntryTarget;
  resolveTransitionValue(operation: TransitionPlanOperation): string | undefined;
}>;

export function webEntryTarget(url: string): WebEntryTarget {
  return Object.freeze({ kind: "url", url });
}
