import type { JourneyInputAction } from "@openuji/journey-core";
import type {
  ActivationBackedInputModalityDecision,
  ActivationBackedTransitionPlanOperation,
  ControlFlowPlanOperation,
  JourneyExecutionDescriptor,
  StatePlanOperation
} from "@openuji/journey-runner";

export type AppiumElement = Readonly<{ elementId: string }>;
export type AndroidDeviceMetrics = Readonly<{ densityDpi?: number; platformVersion?: string }>;

/** The commands every native runtime port has, with the platform's device metrics. Raw mobile command execution is intentionally not public. */
export type NativeAppiumSession<Metrics> = {
  readonly id: string;
  findElements(xpath: string): Promise<readonly AppiumElement[]>;
  tap(elementId: string): Promise<void>;
  setValue(elementId: string, value: string): Promise<void>;
  source(): Promise<string>;
  screenshot(): Promise<string>;
  deviceMetrics(): Promise<Metrics>;
  activateApplication(applicationId: string): Promise<void>;
  openDeepLink(url: string, applicationId: string): Promise<void>;
  close(): Promise<void>;
};

/** Android runtime port. */
export type AppiumSession = NativeAppiumSession<AndroidDeviceMetrics> & {
  terminateApplication(applicationId: string, timeoutMs?: number): Promise<void>;
  clearApplication(applicationId: string): Promise<void>;
};

export type AppiumConnection = Readonly<{
  hostname?: string;
  port?: number;
  path?: string;
  protocol?: "http" | "https";
}>;
export type AppiumSessionOptions = Readonly<{ capabilities: Readonly<Record<string, unknown>>; signal?: AbortSignal }>;
export type AppiumSessionFactory = (options: AppiumSessionOptions & AppiumConnection) => Promise<AppiumSession>;

export type AppiumApplicationConfig = Readonly<{
  apk: string;
  package: string;
  activity: string;
}>;
export type AppiumDeviceConfig = Readonly<{
  udid: string;
  capabilities?: Readonly<Record<string, unknown>>;
}>;

/** What an executor observer receives for each operation; the session is the platform's read-only port. */
export type AppiumObservationOf<Session> = Readonly<{
  execution: JourneyExecutionDescriptor;
  /** Per-invocation abort signal; aborted if this observation times out or execution is cancelled. */
  signal?: AbortSignal;
}> & (
  | Readonly<{
      stage: "state-asserted" | "transition-ready";
      operation: StatePlanOperation | ActivationBackedTransitionPlanOperation;
      session: Session;
      targets: readonly AppiumElement[];
      expectedMatchCount: number;
      decision?: ActivationBackedInputModalityDecision;
    }>
  | Readonly<{ stage: "transition-completed"; operation: ActivationBackedTransitionPlanOperation }>
  | Readonly<{ stage: "control-flow-recorded"; operation: ControlFlowPlanOperation }>
);

export type AppiumExecutionObserverOf<Session> = {
  readonly name: string;
  readonly version?: string;
  onExecutionStarted?(input: { readonly execution: JourneyExecutionDescriptor }): Promise<void> | void;
  onAction?(action: JourneyInputAction): Promise<void> | void;
  observeOperation?(observation: AppiumObservationOf<Session>): Promise<void> | void;
};

export type AppiumOperationObservation = AppiumObservationOf<AppiumSession>;
export type AppiumExecutionObserver = AppiumExecutionObserverOf<AppiumSession>;
