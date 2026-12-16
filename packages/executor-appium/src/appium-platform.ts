import type { ResolvedMaterializationStep, ResolvedTransitionMaterialization } from "@journey-mesh/execution-model";
import type {
  EntryTarget,
  InvocationGuard,
  JourneyExecutionDescriptor,
  ResolvedAccessibleLocator,
  ResolvedObservationBinding,
  TransitionPlanOperation
} from "@journey-mesh/runner";
import type { AppiumConnection, AppiumDeviceConfig, AppiumExecutionObserverOf, AppiumSessionOptions, NativeAppiumSession } from "./contracts.js";
import type { NativeQueryVocabulary } from "./query-compiler.js";

/** The application binding a native executor needs from its client. */
export type NativeJourneyClient = Readonly<{
  resolveEntry(operation: EntryTarget): Readonly<{ kind: "application" }> | Readonly<{ kind: "deep-link"; url: string }>;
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
  verifyInstallation?: (input: { udid: string; execution: Pick<JourneyExecutionDescriptor, "runId" | "executionId" | "inputMode">; signal?: AbortSignal }) => Promise<void>;
}>;

/** How a platform performs the step chain of a touch TransitionMaterialization. */
export type NativeTouch<Session> = Readonly<{
  /** Touch modalities this platform performs through TransitionMaterializations. */
  modalities: readonly string[];
  /** MoveKind IRIs this platform performs in MoveSteps. */
  moveKinds: readonly string[];
  /** Refuses a materialization the platform cannot perform. */
  validate(materialization: ResolvedTransitionMaterialization): void;
  /** The query that finds an object named by a locator (start, endpoint, or step). */
  locatorQuery(locator: ResolvedAccessibleLocator, options?: { requireVisible?: boolean }): string;
  /** The query that finds the target of a step with its own locator. */
  stepQuery(step: ResolvedMaterializationStep, locator: ResolvedAccessibleLocator): string;
  /** The gesture a step's action events record. */
  gesture(step: ResolvedMaterializationStep): string;
  perform(session: Session, step: ResolvedMaterializationStep, elementId: string): Promise<void>;
}>;

/** Everything that differs between the native platforms one shared Appium execution drives. */
export type AppiumPlatform<
  Session extends NativeAppiumSession<unknown>,
  Options extends NativeAppiumExecutorOptions<Session, object, NativeJourneyClient>
> = Readonly<{
  /** Platform identifier for materialisation recognition and policy selection. */
  id: "android" | "ios";
  /** The executor name recorded for every operation. */
  name: string;
  /** Names the executor in its errors, e.g. `Appium iOS`. */
  label: string;
  /** Names the native locator in match-count errors, e.g. `Native iOS`. */
  locatorLabel: string;
  vocabulary: NativeQueryVocabulary;
  observationQuery(bindings: readonly ResolvedObservationBinding[]): string;
  /** Refuses an application configuration without its identity or its artifact. */
  validateApplication(application: Options["application"]): void;
  /** The application the session activates and opens deep links in. */
  applicationId(application: Options["application"]): string;
  capabilities(device: AppiumDeviceConfig, options: Options): Readonly<Record<string, unknown>>;
  defaultSessionFactory: (options: AppiumSessionOptions & AppiumConnection) => Promise<Session>;
  /** The read-only facade an executor observer receives for one invocation. */
  guard(session: Session, guard: InvocationGuard): Session;
  touch: NativeTouch<Session>;
}>;
