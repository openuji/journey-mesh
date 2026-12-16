import type {
  ControlFlowPlanOperation,
  EntryTarget,
  InputModalityDecision,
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

/**
 * Route operations without introducing runtime or model-specific configuration. A session starts `children`,
 * or the executors its plan needs when they are not named. A session without a plan needs them named.
 */
export function routedExecutor(resolve: (operation: EntryTarget) => JourneyExecutor, children?: readonly JourneyExecutor[]): JourneyExecutor {
  const cache = new WeakMap<EntryTarget, JourneyExecutor>();
  const select = (operation: EntryTarget) => {
    let executor = cache.get(operation);
    if (!executor) { executor = resolve(operation); cache.set(operation, executor); }
    return executor;
  };
  return {
    name: "@journey-mesh/runner/routed-executor",
    version: "0.1.0",
    describeOperation(operation) {
      const executor = select(operation);
      return componentDescriptor(executor.describeOperation?.(operation) ?? executor);
    },
    validateTransitionDecision(operation, decision) {
      select(operation).validateTransitionDecision?.(operation, decision);
    },
    establishesStart(operation, materialization) {
      return select(operation).establishesStart?.(operation, materialization) ?? false;
    },
    createSession(input) { return new RoutedExecutorSession(input, select, children); }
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
    private readonly resolve: (operation: EntryTarget) => JourneyExecutor,
    private readonly children: readonly JourneyExecutor[] | undefined
  ) {}

  async start(): Promise<void> {
    // Resolve the whole plan before allocating resources.
    const executors = this.children ?? this.input.context.plan?.operations.map((operation) => this.resolve(operation));
    if (!executors) throw new Error("A routed executor without a plan must be given its children");
    for (const executor of new Set(executors)) {
      this.input.context.signal?.throwIfAborted();
      const execution = assertExecutorSession(executor.createSession(this.input), executor.name);
      // Registered before start, so a partially started child is closed too.
      this.input.resources.defer(`Executor ${executor.name} cleanup`, () => execution.close?.());
      this.executions.set(executor, execution);
      await execution.start();
    }
    this.input.context.signal?.throwIfAborted();
  }

  async openEntry(operation: EntryTarget): Promise<void> {
    await this.executionForOperation(operation).openEntry(operation);
  }

  async assertState(operation: StatePlanOperation): Promise<void> {
    await this.executionForOperation(operation).assertState(operation);
  }

  async confirmState(operation: StatePlanOperation): Promise<void> {
    const execution = this.executionForOperation(operation);
    if (!execution.confirmState) throw new Error(`Executor ${this.resolve(operation).name} cannot confirm a State again`);
    await execution.confirmState(operation);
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

  private executionForOperation(operation: EntryTarget): JourneyExecutorSession {
    const executor = this.resolve(operation);
    const execution = this.executions.get(executor);
    if (!execution) {
      throw new Error(`Executor ${executor.name} was not started for touchpoint ${operation.touchpointId}`);
    }
    return execution;
  }
}

