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
  withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;
}>;

export class JourneyObserverDispatcher {
  private readonly disabled = new Set<JourneyObserver>();

  constructor(
    private readonly journeyObservers: readonly JourneyObserver[],
    private readonly options: JourneyObserverDispatcherOptions = {}
  ) {}

  async runStarted(input: JourneyObserverRunStartedInput, externalSignal?: AbortSignal): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunStarted?.(input),
      {
        hook: "onRunStarted",
        signal: externalSignal,
        timeoutMs: this.options.timeoutMs,
        reportError: this.options.reportError,
        withoutExecutionTimer: this.options.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }

  async executionStarted(execution: JourneyExecutionDescriptor, externalSignal?: AbortSignal): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionStarted?.({ execution }),
      {
        hook: "onExecutionStarted",
        signal: externalSignal,
        timeoutMs: this.options.timeoutMs,
        reportError: this.options.reportError,
        withoutExecutionTimer: this.options.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }

  async executionCompleted(execution: JourneyExecutionDescriptor, result: ExecutionResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onExecutionCompleted?.({ execution, result }),
      {
        hook: "onExecutionCompleted",
        timeoutMs: this.options.timeoutMs,
        reportError: this.options.reportError,
        withoutExecutionTimer: this.options.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }

  async runCompleted(result: RunResult): Promise<void> {
    await dispatchObservers(
      this.journeyObservers,
      (observer) => observer.onRunCompleted?.({ result }),
      {
        hook: "onRunCompleted",
        timeoutMs: this.options.timeoutMs,
        reportError: this.options.reportError,
        withoutExecutionTimer: this.options.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }
}
