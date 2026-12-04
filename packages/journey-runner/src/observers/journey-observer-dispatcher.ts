import type { ExecutionResult, RunResult } from "../results/contracts.js";
import type {
  JourneyExecutionDescriptor,
  JourneyObserver,
  JourneyObserverRunStartedInput
} from "./contracts.js";
import { dispatchObservers, type ObserverDispatchPolicy } from "./dispatch.js";

export class JourneyObserverDispatcher {
  /** Run-boundary and completion hooks are delivered after cancellation too, so they never take its signal. */
  private readonly uncancellable: ObserverDispatchPolicy;

  constructor(
    private readonly journeyObservers: readonly JourneyObserver[],
    private readonly policy: ObserverDispatchPolicy = {}
  ) {
    this.uncancellable = Object.freeze({ ...policy, signal: undefined });
  }

  async runStarted(input: JourneyObserverRunStartedInput): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunStarted?.(input),
      { ...this.uncancellable, hook: "onRunStarted" }
    );
  }

  async executionStarted(execution: JourneyExecutionDescriptor): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionStarted?.({ execution }),
      { ...this.policy, hook: "onExecutionStarted" }
    );
  }

  async executionCompleted(execution: JourneyExecutionDescriptor, result: ExecutionResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionCompleted?.({ execution, result }),
      { ...this.uncancellable, hook: "onExecutionCompleted" }
    );
  }

  async runCompleted(result: RunResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunCompleted?.({ result }),
      { ...this.uncancellable, hook: "onRunCompleted" }
    );
  }
}
