import type { JourneyPlan } from "@openuji/journey-execution-model";

import type { ExecutionResult, JourneyInputModeAssessment, RunResult } from "../results/contracts.js";

export type JourneyComponentDescriptor = {
  readonly name: string;
  readonly version?: string;
};

export type JourneyInputModeDescriptor = {
  readonly id: string;
  readonly label?: string;
};

export type JourneyExecutionDescriptor = {
  readonly runId: string;
  readonly executionId: string;
  readonly inputMode: JourneyInputModeDescriptor;
  readonly plan: JourneyPlan;
};

export type JourneyObserver = {
  readonly name: string;
  readonly version?: string;
  onRunStarted?(input: JourneyObserverRunStartedInput): Promise<void> | void;
  onRunCompleted?(input: JourneyObserverRunCompletedInput): Promise<void> | void;
  onExecutionStarted?(input: JourneyObserverExecutionStartedInput): Promise<void> | void;
  onExecutionCompleted?(input: JourneyObserverExecutionCompletedInput): Promise<void> | void;
};

export type JourneyObserverRunStartedInput = {
  readonly runId: string;
  readonly plan: JourneyPlan;
  readonly inputModes: readonly JourneyInputModeDescriptor[];
  readonly assessments: readonly JourneyInputModeAssessment[];
  readonly executor: JourneyComponentDescriptor;
};

export type JourneyObserverRunCompletedInput = {
  readonly result: RunResult;
};

export type JourneyObserverExecutionStartedInput = {
  readonly execution: JourneyExecutionDescriptor;
};

export type JourneyObserverExecutionCompletedInput = {
  readonly execution: JourneyExecutionDescriptor;
  readonly result: ExecutionResult;
};

export function componentDescriptor(
  component: {
    readonly name: string;
    readonly version?: string;
  }
): JourneyComponentDescriptor {
  return Object.freeze({
    name: component.name,
    ...(component.version ? { version: component.version } : {})
  });
}

export function inputModeDescriptor(
  inputMode: {
    readonly id: string;
    readonly label?: string;
  }
): JourneyInputModeDescriptor {
  return Object.freeze({
    id: inputMode.id,
    ...(inputMode.label ? { label: inputMode.label } : {})
  });
}

export function executionDescriptor(
  context: {
    readonly runId: string;
    readonly executionId: string;
    readonly inputMode: {
      readonly id: string;
      readonly label?: string;
    };
    readonly plan: JourneyPlan;
  }
): JourneyExecutionDescriptor {
  return Object.freeze({
    runId: context.runId,
    executionId: context.executionId,
    inputMode: inputModeDescriptor(context.inputMode),
    plan: context.plan
  });
}
