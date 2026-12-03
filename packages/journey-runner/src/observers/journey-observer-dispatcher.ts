import type { JourneyRunError } from "../errors.js";
import type { ExecutionResult, RunResult } from "../results/contracts.js";
import type {
  JourneyExecutionDescriptor,
  JourneyObserver,
  JourneyObserverRunStartedInput
} from "./contracts.js";
import { dispatchObservers } from "./dispatch.js";

export type JourneyObserverDispatcherOptions = Readonly<{
  timeoutMs?: number;
  reportError?: (error: JourneyRunError) => void;
}>;

export class JourneyObserverDispatcher {
  constructor(
    private readonly journeyObservers: readonly JourneyObserver[],
    private readonly options: JourneyObserverDispatcherOptions = {}
  ) {}

  async runStarted(input: JourneyObserverRunStartedInput): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunStarted?.(input),
      { hook: "onRunStarted", timeoutMs: this.options.timeoutMs, reportError: this.options.reportError }
    );
  }

  async executionStarted(execution: JourneyExecutionDescriptor, signal?: AbortSignal): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionStarted?.({ execution }),
      { hook: "onExecutionStarted", signal, timeoutMs: this.options.timeoutMs, reportError: this.options.reportError }
    );
  }

  async executionCompleted(execution: JourneyExecutionDescriptor, result: ExecutionResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionCompleted?.({ execution, result }),
      { hook: "onExecutionCompleted", timeoutMs: this.options.timeoutMs, reportError: this.options.reportError }
    );
  }

  async runCompleted(result: RunResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunCompleted?.({ result }),
      { hook: "onRunCompleted", timeoutMs: this.options.timeoutMs, reportError: this.options.reportError }
    );
  }
}
