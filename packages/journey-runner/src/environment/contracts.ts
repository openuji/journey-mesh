import type {
  InputModalityDecision,
  ResolvedEffect,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";
import type { JourneyExecutionContext } from "../executors/contracts.js";
import type { ResourceOwner } from "../resource-scope.js";

export type JourneyEnvironmentTeardownInput = {
  readonly context: JourneyExecutionContext;
  readonly executionFailed: boolean;
};

export type JourneyEffectVerificationInput = {
  readonly context: JourneyExecutionContext;
  readonly operation: TransitionPlanOperation;
  readonly effect: ResolvedEffect;
  readonly decision?: InputModalityDecision;
};

/** Shared service fixtures and checks, independent of automation runtimes. */
export type JourneyEnvironment = {
  /** Fixtures registered with `resources` are disposed in reverse before teardown, also after a failed or abandoned setup. */
  setup?(context: JourneyExecutionContext, resources: ResourceOwner): Promise<void> | void;
  teardown?(input: JourneyEnvironmentTeardownInput): Promise<void> | void;
  verifyEffect?(input: JourneyEffectVerificationInput): Promise<void> | void;
};
