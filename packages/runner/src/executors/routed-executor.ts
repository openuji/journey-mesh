import type {
  ControlFlowPlanOperation,
  InputModalityDecision,
  JourneyPlanOperation,
  StatePlanOperation,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";

import type {
  JourneyExecutor,
  JourneyExecutorSession,
  JourneyExecutorSessionInput
} from "./contracts.js";
import { componentDescriptor } from "../observers/contracts.js";
import { assertExecutorSession } from "./validate-session.js";

export function assertScopedFocusSupport(operation: JourneyPlanOperation, capability: Pick<JourneyExecutor, "verifiesScopedFocus">) {
  if ("scopedFocus" in operation && capability.verifiesScopedFocus !== true)
    throw new Error(`Executor cannot verify scoped focus for ${operation.id}`);
}

export function describeExecutorOperation(executor: JourneyExecutor, operation: JourneyPlanOperation) {
  assertScopedFocusSupport(operation, executor);
  return componentDescriptor(executor.describeOperation?.(operation) ?? executor);
}

/** Route operations without introducing runtime or model-specific configuration. */
export function routedExecutor(resolve: (operation: JourneyPlanOperation) => JourneyExecutor): JourneyExecutor {
  const cache = new WeakMap<JourneyPlanOperation, JourneyExecutor>();
  const select = (operation: JourneyPlanOperation) => {
    let executor = cache.get(operation);
    if (!executor) { executor = resolve(operation); cache.set(operation, executor); }
    return executor;
  };
  return {
    name: "@journey-mesh/runner/routed-executor",
    version: "0.1.0",
    verifiesScopedFocus: true,
    describeOperation(operation) {
      return describeExecutorOperation(select(operation), operation);
    },
    validateTransitionDecision(operation, decision) {
      select(operation).validateTransitionDecision?.(operation, decision);
    },
    createSession(input) { return new RoutedExecutorSession(input, select); }
  };
}

/**
 * Owns no resources itself: each child's close is registered with the input mode's resource scope before
 * the child starts, so children close in reverse, each within its own cleanup window, before teardown.
 */
class RoutedExecutorSession implements JourneyExecutorSession {
  private readonly executions = new Map<JourneyExecutor, JourneyExecutorSession>();

  constructor(
    private readonly input: JourneyExecutorSessionInput,
    private readonly resolve: (operation: JourneyPlanOperation) => JourneyExecutor
  ) {}

  async start(): Promise<void> {
    // Resolve the whole plan before allocating resources.
    const executors = new Set(
      this.input.context.plan.operations.map((operation) => this.resolve(operation))
    );
    for (const executor of executors) {
      this.input.context.signal?.throwIfAborted();
      const execution = assertExecutorSession(executor.createSession(this.input), executor.name);
      // Registered before start, so a partially started child is closed too.
      this.input.resources.defer(`Executor ${executor.name} cleanup`, () => execution.close?.());
      this.executions.set(executor, execution);
      await execution.start();
    }
    this.input.context.signal?.throwIfAborted();
  }

  async openEntry(operation: JourneyPlanOperation): Promise<void> {
    await this.executionForOperation(operation).openEntry(operation);
  }

  async assertState(operation: StatePlanOperation): Promise<void> {
    await this.executionForOperation(operation).assertState(operation);
  }

  async performTransition(
    operation: TransitionPlanOperation,
    decision?: InputModalityDecision
  ): Promise<void> {
    await this.executionForOperation(operation).performTransition(operation, decision);
  }

  async recordControlFlow(operation: ControlFlowPlanOperation): Promise<void> {
    await this.executionForOperation(operation).recordControlFlow(operation);
  }

  private executionForOperation(operation: JourneyPlanOperation): JourneyExecutorSession {
    const executor = this.resolve(operation);
    const execution = this.executions.get(executor);
    if (!execution) {
      throw new Error(`Executor ${executor.name} was not started for touchpoint ${operation.touchpointId}`);
    }
    return execution;
  }
}

