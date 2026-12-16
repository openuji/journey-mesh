import type {
  InputModalityDecision,
  ResolvedEffect,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { JourneySessionContext } from "../executors/contracts.js";
import type { ResourceOwner } from "../resource-scope.js";

export type JourneyEnvironmentTeardownInput = {
  readonly context: JourneySessionContext;
  readonly executionFailed: boolean;
};

export type JourneyEffectVerificationInput = {
  readonly context: JourneySessionContext;
  readonly operation: TransitionPlanOperation;
  readonly effect: ResolvedEffect;
  readonly decision?: InputModalityDecision;
};

/** Shared service fixtures and checks, independent of automation runtimes. */
export type JourneyEnvironment = {
  /** Fixtures registered with `resources` are disposed in reverse before teardown, also after a failed or abandoned setup. */
  setup?(context: JourneySessionContext, resources: ResourceOwner): Promise<void> | void;
  teardown?(input: JourneyEnvironmentTeardownInput): Promise<void> | void;
  verifyEffect?(input: JourneyEffectVerificationInput): Promise<void> | void;
};
