import { keyboardTextEntryInputModalityId, touchInputModalityId, type ResolvedTransitionMaterialization } from "@journey-mesh/execution-model";
import { immutableSnapshot, type JourneyInputAction } from "@journey-mesh/core";
import type { MaterialisingExecutor } from "@journey-mesh/plugin";
import {
  dispatchObservers,
  executionDescriptor,
  inputModeDescriptor,
  TransitionAttemptError,
  type EntryTarget,
  type InputModalityDecision,
  type JourneyExecutionDescriptor,
  type JourneyExecutor,
  type JourneyExecutorSession,
  type JourneyExecutorSessionInput,
  type JourneyPlanOperation,
  type RequiredMovement,
  type ResolvedAccessibleLocator,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeJourneyClient, NativeTouch } from "./appium-platform.js";
import type { AppiumDeviceConfig, AppiumObservationOf, NativeAppiumSession } from "./contracts.js";
import type { ConfiguredNativePolicy } from "./materialisation/policy.js";
import { AppiumMaterialisationProvider, type NativeScreens } from "./materialisation/provider.js";
import { appiumCommandForModality } from "./queries.js";

type Options<Session> = NativeAppiumExecutorOptions<Session, object, NativeJourneyClient>;
type ActionMeta = Readonly<{ command: string; gesture: string; materializationId?: string; stepId?: string }>;
type NativeValidationPlatform = Pick<AppiumPlatform<NativeAppiumSession<unknown>, Options<NativeAppiumSession<unknown>>>, "label" | "observationQuery" | "touch">;

/** Shared step-chain validation for Android and iOS touch materialisations. */
export function validateNativeTouchMaterialization(
  label: string,
  locatorQuery: (locator: ResolvedAccessibleLocator, options?: { requireVisible?: boolean }) => string,
  moveKinds: readonly string[],
  materialization: ResolvedTransitionMaterialization
): void {
  if (materialization.startLocator) locatorQuery(materialization.startLocator);
  if (materialization.sourceLocator) locatorQuery(materialization.sourceLocator);
  if (materialization.destinationLocator) locatorQuery(materialization.destinationLocator);
  if (materialization.steps.length === 0) throw new Error(`Materialization ${materialization.id}: at least one step is required`);
  for (const step of materialization.steps) {
    const where = `Materialization ${materialization.id} step ${step.id}`;
    if (step.locator) locatorQuery(step.locator, { requireVisible: step.kind !== "move" });
    if (step.kind === "move") {
      if (!step.moveKind) throw new Error(`${where}: a MoveStep without stepMoveKindRef cannot be performed`);
      if (materialization.modality.id !== touchInputModalityId || !moveKinds.includes(step.moveKind.id)) {
        throw new Error(`${where}: ${label} does not support ${step.moveKind.id} through ${materialization.modality.id}`);
      }
    } else if (step.kind === "shortcut") {
      throw new Error(`${where}: ${label} does not perform ShortcutSteps through ${materialization.modality.id}`);
    }
  }
}

/** Shared native operation validation for Android and iOS, driven by platform query compilation and touch support. */
export function validateNativeOperation(platform: NativeValidationPlatform, operation: JourneyPlanOperation): void {
  if (operation.kind === "state") {
    if (!Number.isInteger(operation.target.expectedMatchCount) || operation.target.expectedMatchCount < 0) {
      throw new Error(`Invalid native match count ${operation.target.expectedMatchCount}`);
    }
    platform.observationQuery(operation.target.bindings);
  } else if (operation.kind === "transition") {
    validateNativeTransition(platform, operation);
  }
}

/** Validate an unresolved native interaction requirement before materialisation (no open-plan bypass). */
export function validateNativeRequirement(platform: NativeValidationPlatform, movement: RequiredMovement): void {
  platform.observationQuery(requireNativeObservation(platform, movement).bindings);
}

function requireNativeObservation(platform: NativeValidationPlatform, step: Pick<TransitionPlanOperation, "transition" | "observation">) {
  if (!step.observation) {
    throw new Error(`Transition ${step.transition.id}: ${platform.label} requires an observable native target to perform interactive transitions`);
  }
  return step.observation;
}

function validateNativeTransition(platform: NativeValidationPlatform, operation: TransitionPlanOperation): void {
  if (operation.interaction.kind !== "input") return;
  platform.observationQuery(requireNativeObservation(platform, operation).bindings);
  const all = [...operation.interaction.materializations, ...(operation.interaction.fallbacks ?? [])];
  for (const materialization of all) {
    if (platform.touch.modalities.includes(materialization.modality.id)) {
      platform.touch.validate(materialization);
    } else if (materialization.modality.id === keyboardTextEntryInputModalityId) {
      throw new Error(`Transition ${operation.transition.id}: ${platform.label} does not perform TransitionMaterialization ${materialization.id} (${materialization.modality.id})`);
    }
  }
  const allowsTouch = operation.interaction.requiredInputModalityProfiles.some((item) => item.modalities.some((m) => m.id === touchInputModalityId));
  if (allowsTouch && !operation.interaction.materializations.some((item) => item.modality.id === touchInputModalityId)) {
    throw new Error(`Transition ${operation.transition.id}: ${touchInputModalityId} requires a TransitionMaterialization`);
  }
}

/** Authoritative native decision validation shared across preflight, runtime runner checks, and session execution. */
export function validateNativeDecision(platform: NativeValidationPlatform, operation: TransitionPlanOperation, decision: InputModalityDecision): void {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  requireNativeObservation(platform, operation);
  if (platform.touch.modalities.includes(decision.modality.id)) {
    const { materialization } = decision;
    if (!materialization || materialization.modality.id !== decision.modality.id) {
      throw new Error(`Transition ${operation.transition.id}: ${platform.label} performs ${decision.modality.id} only through a declared TransitionMaterialization`);
    }
    platform.touch.validate(materialization);
    for (const fallback of decision.fallbacks ?? []) {
      if (platform.touch.modalities.includes(fallback.modality.id)) platform.touch.validate(fallback);
    }
    return;
  }
  if (decision.materialization) {
    throw new Error(`Transition ${operation.transition.id}: ${platform.label} does not perform TransitionMaterialization ${decision.materialization.id}`);
  }
  if (appiumCommandForModality(decision.modality.id) !== "type") {
    throw new Error(`Transition ${operation.transition.id}: ${platform.label} performs ${decision.modality.id} only through a declared TransitionMaterialization`);
  }
}

/** A native Appium executor: the shared execution, driven by what the platform supplies. */
export function nativeAppiumExecutor<Session extends NativeAppiumSession<unknown>, O extends Options<Session>>(
  platform: AppiumPlatform<Session, O>,
  options: O
): JourneyExecutor {
  const configured = freezeOptions(platform, options);
  return Object.freeze({
    name: platform.name,
    version: "0.1.0",
    describeOperation(operation) {
      if (!configured.devices[operation.touchpointId]) throw new Error(`No ${platform.label} device for touchpoint ${operation.touchpointId}`);
      validateNativeOperation(platform, operation);
      return Object.freeze({ name: platform.name, version: "0.1.0" });
    },
    validateTransitionDecision(operation, decision) {
      if (!configured.devices[operation.touchpointId]) throw new Error(`No ${platform.label} device for touchpoint ${operation.touchpointId}`);
      validateNativeDecision(platform, operation, decision);
    },
    establishesStart(_operation, materialization) {
      return platform.touch.modalities.includes(materialization.modality.id) && materialization.startLocator !== undefined;
    },
    createSession: (input) => new NativeAppiumExecution(input, configured, platform)
  });
}

/** The executor of a native test run, paired with a materialisation provider reading its latest live session. */
export function nativeMaterialisingExecutor<Session extends NativeAppiumSession<unknown>, O extends Options<Session>>(
  platform: AppiumPlatform<Session, O>,
  options: O,
  policy: ConfiguredNativePolicy
): MaterialisingExecutor {
  const configured = freezeOptions(platform, options);
  const base = nativeAppiumExecutor(platform, configured);
  let session: NativeAppiumExecution<Session, O> | undefined;
  const screens: NativeScreens = {
    async sessionFor(operation) {
      if (!session) throw new Error("Materialisations are derived in a running session");
      return session.sessionFor(operation);
    },
    async waitReady(operation, query) {
      if (session) await session.waitForQuery(operation, query);
    },
    isAborted: () => Boolean(session?.aborted)
  };
  return Object.freeze({
    executor: Object.freeze({ ...base, createSession: (input: JourneyExecutorSessionInput) => session = new NativeAppiumExecution(input, configured, platform) }),
    provider: new AppiumMaterialisationProvider(platform, policy, screens)
  });
}

/** One device session is held by one actor and touchpoint. */
export function appiumSessionKey(operation: EntryTarget): string {
  return JSON.stringify([operation.actorId, operation.touchpointId]);
}

class NativeAppiumExecution<Session extends NativeAppiumSession<unknown>, O extends Options<Session>> implements JourneyExecutorSession {
  private actionSequence = 0;
  private started = false;
  /** One session per device, held by the actor and touchpoint that opened it and shared by concurrent requests. */
  private readonly devices = new Map<string, Readonly<{ key: string; session: Promise<Session> }>>();
  private readonly execution?: JourneyExecutionDescriptor;

  constructor(
    private readonly input: JourneyExecutorSessionInput,
    private readonly options: O,
    private readonly platform: AppiumPlatform<Session, O>
  ) {
    const { plan } = input.context;
    if (!plan && (options.executionObservers?.length ?? 0) > 0) throw new Error("The Appium executor performs complete plans only");
    if (plan) this.execution = executionDescriptor({ ...input.context, plan });
  }

  get aborted(): boolean { return Boolean(this.input.context.signal?.aborted); }

  /** Package-internal live session handle for materialisation derivation. */
  sessionFor(operation: EntryTarget): Promise<Session> {
    return this.sessionForOperation(operation);
  }

  /** Wait briefly for an observed target before reading the accessibility hierarchy for derivation. */
  async waitForQuery(operation: EntryTarget, query: string): Promise<void> {
    const session = await this.sessionForOperation(operation);
    await this.assertCount(session, query, 1);
  }

  async start(): Promise<void> {
    this.input.context.signal?.throwIfAborted();
    await this.options.prepare?.(this.input.context.signal);
    this.input.context.signal?.throwIfAborted();
    if (this.execution) {
      await dispatchObservers(this.options.executionObservers ?? [], (observer) => observer.onExecutionStarted?.({ execution: this.execution! }), { ...this.input.context.observerDispatch, hook: "onExecutionStarted" });
    }
    this.input.context.signal?.throwIfAborted();
    this.started = true;
  }

  async openEntry(operation: EntryTarget): Promise<void> {
    const session = await this.sessionForOperation(operation);
    const target = this.options.client.resolveEntry(operation);
    this.input.context.signal?.throwIfAborted();
    const applicationId = this.platform.applicationId(this.options.application);
    if (target.kind === "application") await session.activateApplication(applicationId);
    else await session.openDeepLink(target.url, applicationId);
    this.input.context.signal?.throwIfAborted();
  }

  async assertState(operation: StatePlanOperation): Promise<void> {
    const query = this.platform.observationQuery(operation.target.bindings);
    const session = await this.sessionForOperation(operation);
    const targets = await this.assertCount(session, query, operation.target.expectedMatchCount);
    await this.observe({ stage: "state-asserted", operation, session, targets, expectedMatchCount: operation.target.expectedMatchCount });
  }

  /** Immediate source-State confirmation for continuation authorization; publishes no observer events. */
  async confirmState(operation: StatePlanOperation): Promise<void> {
    const query = this.platform.observationQuery(operation.target.bindings);
    const session = await this.sessionForOperation(operation);
    await this.assertCountOnce(session, query, operation.target.expectedMatchCount);
  }

  async performTransition(...[operation, decision]: Parameters<JourneyExecutorSession["performTransition"]>): Promise<void> {
    this.requireStarted();
    if (!decision) {
      if (operation.interaction.kind === "input") throw new Error(`Transition ${operation.transition.id} requires an input modality decision`);
      await this.observe({ stage: "transition-completed", operation });
      return;
    }
    const observed = decision.fallbacks !== undefined;
    let dispatched = false;
    try {
      validateNativeDecision(this.platform, operation, decision);
      const query = this.platform.observationQuery(operation.observation!.bindings);
      const session = await this.sessionForOperation(operation);
      const targets = await this.assertCount(session, query, 1);
      await this.observe({ stage: "transition-ready", operation, session, targets, decision, expectedMatchCount: 1 });
      if (this.platform.touch.modalities.includes(decision.modality.id)) {
        await this.performTouch(operation, decision, this.platform.touch, session, targets, () => { dispatched = true; });
        return;
      }
      this.input.context.signal?.throwIfAborted();
      // Resolve text before announcing an actual command attempt.
      const text = this.options.client.resolveTransitionValue(operation);
      if (!text) throw new Error(`Transition ${operation.transition.id} requires a text value`);
      await this.recordAction(operation, decision.modality.id, { command: "type", gesture: "type" }, () => {
        dispatched = true;
        return session.setValue(targets[0]!.elementId, text);
      });
      this.input.context.signal?.throwIfAborted();
    } catch (error) {
      if (!observed) throw error;
      throw new TransitionAttemptError(error, dispatched
        ? { kind: "uncertain", reason: "native input was already dispatched to the application" }
        : { kind: "observed-unchanged" });
    }
  }

  /** Performs the declared step chain of a touch TransitionMaterialization, one recorded action per step. */
  private async performTouch(
    operation: TransitionPlanOperation,
    decision: InputModalityDecision,
    touch: NativeTouch<Session>,
    session: Session,
    targets: readonly { elementId: string }[],
    onDispatch: () => void
  ): Promise<void> {
    const materialization = decision.materialization!;
    if (materialization.sourceLocator) await this.assertCount(session, touch.locatorQuery(materialization.sourceLocator), 1);
    if (materialization.startLocator) await this.assertCount(session, touch.locatorQuery(materialization.startLocator), 1);
    for (const step of materialization.steps) {
      this.input.context.signal?.throwIfAborted();
      const stepTargets = step.locator ? await this.assertCount(session, touch.stepQuery(step, step.locator), 1) : targets;
      const meta = { command: step.kind === "move" ? "move" : "activate", gesture: touch.gesture(step), materializationId: materialization.id, stepId: step.id };
      await this.recordAction(operation, decision.modality.id, meta, () => {
        onDispatch();
        return touch.perform(session, step, stepTargets[0]!.elementId);
      });
    }
    if (materialization.destinationLocator) await this.assertCount(session, touch.locatorQuery(materialization.destinationLocator), 1);
    this.input.context.signal?.throwIfAborted();
  }

  async recordControlFlow(operation: Parameters<JourneyExecutorSession["recordControlFlow"]>[0]): Promise<void> {
    this.requireStarted();
    await this.observe({ stage: "control-flow-recorded", operation });
  }

  private async sessionForOperation(operation: EntryTarget): Promise<Session> {
    this.requireStarted();
    const key = appiumSessionKey(operation);
    const device = this.options.devices[operation.touchpointId];
    if (!device) throw new Error(`No ${this.platform.label} device for touchpoint ${operation.touchpointId}`);
    const held = this.devices.get(device.udid);
    if (held && held.key !== key) throw new Error(`${this.platform.label} device ${device.udid} is already allocated to another actor/touchpoint session`);
    if (held) return held.session;
    const session = this.openSession(device);
    this.devices.set(device.udid, Object.freeze({ key, session }));
    return session;
  }

  private async openSession(device: AppiumDeviceConfig): Promise<Session> {
    const { signal } = this.input.context;
    const capabilities = this.platform.capabilities(device, this.options);
    const createSession = this.options.sessionFactory ?? this.platform.defaultSessionFactory;
    const session = await this.input.resources.acquire(
      `${this.platform.label} session on ${device.udid}`,
      () => createSession({ ...this.options.connection, capabilities, signal }),
      (session) => session.close()
    );
    signal?.throwIfAborted();
    const identity = this.execution ?? {
      runId: this.input.context.runId,
      executionId: this.input.context.executionId,
      inputMode: inputModeDescriptor(this.input.context.inputMode)
    };
    await this.options.verifyInstallation?.({ udid: device.udid, execution: identity, signal });
    signal?.throwIfAborted();
    return session;
  }

  private async assertCountOnce(session: Session, query: string, expected: number) {
    if (!Number.isInteger(expected) || expected < 0) throw new Error(`Invalid native match count ${expected}`);
    this.input.context.signal?.throwIfAborted();
    const found = await session.findElements(query);
    this.input.context.signal?.throwIfAborted();
    const unique = Object.freeze(found.filter((item, index) => found.findIndex((other) => other.elementId === item.elementId) === index));
    if (unique.length !== expected) throw new Error(`${this.platform.locatorLabel} locator expected ${expected} matches, found ${unique.length}: ${query}`);
    return unique;
  }

  private async assertCount(session: Session, query: string, expected: number) {
    if (!Number.isInteger(expected) || expected < 0) throw new Error(`Invalid native match count ${expected}`);
    const deadline = Date.now() + (this.options.assertionTimeoutMs ?? 30_000);
    do {
      this.input.context.signal?.throwIfAborted();
      const found = await session.findElements(query);
      this.input.context.signal?.throwIfAborted();
      const unique = Object.freeze(found.filter((item, index) => found.findIndex((other) => other.elementId === item.elementId) === index));
      if (unique.length === expected) return unique;
      if (Date.now() >= deadline) throw new Error(`${this.platform.locatorLabel} locator expected ${expected} matches, found ${unique.length}: ${query}`);
      await new Promise((resolve) => setTimeout(resolve, this.options.pollIntervalMs ?? 250));
    } while (true);
  }

  private async observe(event: Without<AppiumObservationOf<Session>, "execution">): Promise<void> {
    if (!this.execution) return;
    const observation = { ...event, execution: this.execution } as AppiumObservationOf<Session>;
    await dispatchObservers(
      this.options.executionObservers ?? [],
      (observer, guard) => observer.observeOperation?.(
        "session" in observation
          ? Object.freeze({ ...observation, session: this.platform.guard(observation.session, guard), signal: guard.signal })
          : Object.freeze({ ...observation, signal: guard.signal })
      ),
      { ...this.input.context.observerDispatch, hook: `observeOperation:${observation.stage}` }
    );
  }

  /** Announces an attempted command to executor observers, performs it, then reports how it ended. */
  private async recordAction(operation: TransitionPlanOperation, modalityId: string, meta: ActionMeta, work: () => Promise<void>): Promise<void> {
    if (!this.execution) {
      this.input.context.signal?.throwIfAborted();
      await work();
      return;
    }
    const action: JourneyInputAction = Object.freeze({
      id: `${this.execution.executionId}/action/${this.actionSequence++}`,
      runId: this.execution.runId,
      executionId: this.execution.executionId,
      inputModeId: this.execution.inputMode.id,
      operationId: operation.id,
      modalityId,
      command: meta.command,
      ...(meta.materializationId ? { materializationId: meta.materializationId } : {}),
      ...(meta.stepId ? { stepId: meta.stepId } : {}),
      unit: "adapter-command",
      status: "attempted"
    });
    const notify = async (event: JourneyInputAction) => {
      const frozen = Object.freeze(event);
      await dispatchObservers(
        this.options.executionObservers ?? [],
        (observer) => observer.onAction?.(frozen),
        {
          ...this.input.context.observerDispatch,
          hook: "onAction",
          // Keep failed-action delivery decoupled from cancellation so it cannot mask the primary action failure.
          ...(event.status === "failed" ? { signal: undefined } : {})
        }
      );
    };
    try {
      await notify(action);
      this.input.context.signal?.throwIfAborted();
      await work();
    } catch (error) {
      await notify({
        ...action,
        gesture: meta.gesture,
        status: "failed",
        error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) }
      });
      throw error;
    }
    await notify({ ...action, gesture: meta.gesture, status: "completed" });
  }

  private requireStarted(): void {
    this.input.context.signal?.throwIfAborted();
    if (!this.started) throw new Error(`${this.platform.label} execution is not started`);
  }
}

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function freezeOptions<Session extends NativeAppiumSession<unknown>, O extends Options<Session>>(platform: AppiumPlatform<Session, O>, options: O): O {
  const application = Object.freeze({ ...options.application });
  platform.validateApplication(application);
  const connection = options.connection ? Object.freeze({ ...options.connection }) : undefined;
  const devices = Object.freeze(Object.fromEntries(Object.entries(options.devices).map(([id, device]) => [id, Object.freeze({
    ...device,
    ...(device.capabilities ? { capabilities: immutableSnapshot(device.capabilities) } : {})
  })])));
  if (!Object.keys(devices).length) throw new Error(`${platform.label} requires at least one device`);
  for (const [touchpoint, device] of Object.entries(devices)) if (!device.udid) throw new Error(`${platform.label} device for ${touchpoint} has no UDID`);
  const udids = Object.values(devices).map((device) => device.udid);
  if (new Set(udids).size !== udids.length) throw new Error(`Each touchpoint needs its own ${platform.label} device`);
  return Object.freeze({
    ...options,
    application,
    devices,
    ...(connection ? { connection } : {}),
    executionObservers: Object.freeze([...(options.executionObservers ?? [])])
  });
}
