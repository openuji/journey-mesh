import type { ResolvedMaterializationStep, ResolvedTransitionMaterialization } from "@openuji/journey-execution-model";
import type {
  InvocationGuard,
  JourneyExecutionDescriptor,
  JourneyPlanOperation,
  ResolvedAccessibleLocator,
  ResolvedObservationBinding,
  TransitionPlanOperation
} from "@openuji/journey-runner";
import type { AppiumConnection, AppiumDeviceConfig, AppiumExecutionObserverOf, AppiumSessionOptions, NativeAppiumSession } from "./contracts.js";

/** The application binding a native executor needs from its client. */
export type NativeJourneyClient = Readonly<{
  resolveEntry(operation: JourneyPlanOperation): Readonly<{ kind: "application" }> | Readonly<{ kind: "deep-link"; url: string }>;
  resolveTransitionValue(operation: TransitionPlanOperation): string | undefined;
}>;

/** The options every native Appium executor takes; each platform names its session, application and client. */
export type NativeAppiumExecutorOptions<Session, Application extends object, Client extends NativeJourneyClient> = Readonly<{
  client: Client;
  application: Application;
  devices: Readonly<Record<string, AppiumDeviceConfig>>;
  connection?: AppiumConnection;
  sessionFactory?: (options: AppiumSessionOptions & AppiumConnection) => Promise<Session>;
  executionObservers?: readonly AppiumExecutionObserverOf<Session>[];
  assertionTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Idempotent application materialization/checksum verification, with no configuration overrides. */
  prepare?: (signal?: AbortSignal) => Promise<void>;
  /** Local installation evidence is collected before the first modeled interaction on each device. */
  verifyInstallation?: (input: { udid: string; execution: JourneyExecutionDescriptor; signal?: AbortSignal }) => Promise<void>;
}>;

/** How a platform performs the step chain of a TransitionMaterialization through `urn:openuji:input:touch`. */
export type NativeTouch<Session> = Readonly<{
  /** Refuses a materialization the platform cannot perform. */
  validate(materialization: ResolvedTransitionMaterialization): void;
  /** The query that finds the target of a step with its own locator. */
  stepQuery(step: ResolvedMaterializationStep, locator: ResolvedAccessibleLocator): string;
  /** The gesture a step's action events record. */
  gesture(step: ResolvedMaterializationStep): string;
  perform(session: Session, step: ResolvedMaterializationStep, elementId: string): Promise<void>;
}>;

/**
 * Everything that differs between the native platforms one shared Appium execution drives.
 * Without `touch`, a touch decision is refused like any other undeclared modality.
 */
export type AppiumPlatform<
  Session extends NativeAppiumSession<unknown>,
  Options extends NativeAppiumExecutorOptions<Session, object, NativeJourneyClient>
> = Readonly<{
  /** The executor name recorded for every operation. */
  name: string;
  /** Names the executor in its errors, e.g. `Appium iOS`. */
  label: string;
  /** Names the native locator in match-count errors, e.g. `Native iOS`. */
  locatorLabel: string;
  validateOperation(operation: JourneyPlanOperation): void;
  observationQuery(bindings: readonly ResolvedObservationBinding[]): string;
  /** Refuses an application configuration without its identity or its artifact. */
  validateApplication(application: Options["application"]): void;
  /** The application the session activates and opens deep links in. */
  applicationId(application: Options["application"]): string;
  capabilities(device: AppiumDeviceConfig, options: Options): Readonly<Record<string, unknown>>;
  defaultSessionFactory: (options: AppiumSessionOptions & AppiumConnection) => Promise<Session>;
  /** The read-only facade an executor observer receives for one invocation. */
  guard(session: Session, guard: InvocationGuard): Session;
  /** Platform prompts tapped before every locator poll. */
  interruptionQuery: string;
  /** Runtime preconditioning once installation is verified, before the first modeled interaction. */
  prepareSession?(session: Session): Promise<void>;
  touch?: NativeTouch<Session>;
}>;
