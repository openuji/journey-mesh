import type { TransitionInputInteraction } from "@journey-mesh/execution-model";
import { immutableSnapshot, type JourneyInputAction } from "@journey-mesh/core";
import {
  dispatchObservers,
  executionDescriptor,
  type InputModalityDecision,
  type JourneyExecutor,
  type JourneyExecutorSession,
  type JourneyExecutorSessionInput,
  type JourneyPlanOperation,
  type TransitionPlanOperation
} from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeJourneyClient, NativeTouch } from "./appium-platform.js";
import type { AppiumDeviceConfig, AppiumObservationOf, NativeAppiumSession } from "./contracts.js";
import { appiumCommandForModality, appiumSupportsModality, touchInputModalityId } from "./queries.js";

type Options<Session> = NativeAppiumExecutorOptions<Session, object, NativeJourneyClient>;
type ActionMeta = Readonly<{ command: string; gesture: string; materializationId?: string; stepId?: string }>;
type NativeValidationPlatform = Pick<AppiumPlatform<NativeAppiumSession<unknown>, Options<NativeAppiumSession<unknown>>>, "label" | "observationQuery" | "touch">;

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

function requireNativeObservation(platform: NativeValidationPlatform, operation: TransitionPlanOperation) {
  if (!operation.observation) {
    throw new Error(`Transition ${operation.transition.id}: ${platform.label} requires an observable native target to perform interactive transitions`);
  }
  return operation.observation;
}

function validateNativeTransition(platform: NativeValidationPlatform, operation: TransitionPlanOperation): void {
  if (operation.interaction.kind !== "input") return;
  platform.observationQuery(requireNativeObservation(platform, operation).bindings);
  const { requiredInputModalityProfiles, materializations } = operation.interaction;
  for (const materialization of materializations) {
    if (materialization.modality.id === touchInputModalityId && platform.touch) {
      platform.touch.validate(materialization);
    } else if (appiumSupportsModality(materialization.modality.id) || materialization.modality.id === touchInputModalityId) {
      throw new Error(`Transition ${operation.transition.id}: ${platform.label} does not perform TransitionMaterialization ${materialization.id} (${materialization.modality.id}) yet`);
    }
  }
  validateNativeTouchSupport(platform, operation.transition.id, operation.interaction);
}

function validateNativeTouchSupport(platform: NativeValidationPlatform, transitionId: string, interaction: TransitionInputInteraction): void {
  const { requiredInputModalityProfiles, materializations } = interaction;
  if (platform.touch) {
    const allowsTouch = requiredInputModalityProfiles.some((item) => item.modalities.some((m) => m.id === touchInputModalityId));
    if (allowsTouch && !materializations.some((item) => item.modality.id === touchInputModalityId)) {
      throw new Error(`Transition ${transitionId}: ${touchInputModalityId} requires a TransitionMaterialization`);
    }
  } else if (requiredInputModalityProfiles.length > 0 && requiredInputModalityProfiles.every((item) => item.modalities.every((m) => m.id === touchInputModalityId))) {
    throw new Error(`Transition ${transitionId}: ${platform.label} does not perform ${touchInputModalityId} yet`);
  }
}

/** Authoritative native decision validation shared across preflight, runtime runner checks, and session execution. */
export function validateNativeDecision(platform: NativeValidationPlatform, operation: TransitionPlanOperation, decision: InputModalityDecision): void {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  requireNativeObservation(platform, operation);
  if (decision.modality.id === touchInputModalityId && platform.touch) {
    const materialization = decision.materialization;
    if (!materialization || materialization.modality.id !== touchInputModalityId) {
      throw new Error(`Transition ${operation.transition.id}: ${platform.label} performs ${touchInputModalityId} only through a declared TransitionMaterialization`);
    }
    platform.touch.validate(materialization);
    return;
  }
  if (decision.materialization) {
    throw new Error(`Transition ${operation.transition.id}: ${platform.label} does not perform TransitionMaterialization ${decision.materialization.id} yet`);
  }
  appiumCommandForModality(decision.modality.id);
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
    createSession: (input) => new NativeAppiumExecution(input, configured, platform)
  });
}

/** One device session is held by one actor and touchpoint. */
export function appiumSessionKey(operation: JourneyPlanOperation): string {
  return JSON.stringify([operation.actorId, operation.touchpointId]);
}

class NativeAppiumExecution<Session extends NativeAppiumSession<unknown>, O extends Options<Session>> implements JourneyExecutorSession {
  private actionSequence = 0;
  private started = false;
  /** One session per device, held by the actor and touchpoint that opened it and shared by concurrent requests. */
  private readonly devices = new Map<string, Readonly<{ key: string; session: Promise<Session> }>>();
  private readonly execution;

  constructor(
    private readonly input: JourneyExecutorSessionInput,
    private readonly options: O,
    private readonly platform: AppiumPlatform<Session, O>
  ) {
    const { plan } = input.context;
    if (!plan) throw new Error("The Appium executor performs complete plans only");
    this.execution = executionDescriptor({ ...input.context, plan });
  }

  async start(): Promise<void> {
    this.input.context.signal?.throwIfAborted();
    await this.options.prepare?.(this.input.context.signal);
    this.input.context.signal?.throwIfAborted();
    await dispatchObservers(
      this.options.executionObservers ?? [],
      (observer) => observer.onExecutionStarted?.({ execution: this.execution }),
      { ...this.input.context.observerDispatch, hook: "onExecutionStarted" }
    );
    this.input.context.signal?.throwIfAborted();
    this.started = true;
  }

  async openEntry(operation: JourneyPlanOperation): Promise<void> {
    const session = await this.sessionForOperation(operation);
    const target = this.options.client.resolveEntry(operation);
    this.input.context.signal?.throwIfAborted();
    const applicationId = this.platform.applicationId(this.options.application);
    if (target.kind === "application") await session.activateApplication(applicationId);
    else await session.openDeepLink(target.url, applicationId);
    this.input.context.signal?.throwIfAborted();
  }

  async assertState(operation: Parameters<JourneyExecutorSession["assertState"]>[0]): Promise<void> {
    const query = this.platform.observationQuery(operation.target.bindings);
    const session = await this.sessionForOperation(operation);
    const targets = await this.assertCount(session, query, operation.target.expectedMatchCount);
    await this.observe({ execution: this.execution, stage: "state-asserted", operation, session, targets, expectedMatchCount: operation.target.expectedMatchCount });
  }

  async performTransition(...[operation, decision]: Parameters<JourneyExecutorSession["performTransition"]>): Promise<void> {
    this.requireStarted();
    if (!decision) {
      if (operation.interaction.kind === "input") throw new Error(`Transition ${operation.transition.id} requires an input modality decision`);
      await this.observe({ execution: this.execution, stage: "transition-completed", operation });
      return;
    }
    validateNativeDecision(this.platform, operation, decision);
    const query = this.platform.observationQuery(operation.observation!.bindings);
    const session = await this.sessionForOperation(operation);
    const targets = await this.assertCount(session, query, 1);
    await this.observe({ execution: this.execution, stage: "transition-ready", operation, session, targets, decision, expectedMatchCount: 1 });
    if (decision.modality.id === touchInputModalityId && this.platform.touch) {
      return this.performTouch(operation, decision, this.platform.touch, session, targets);
    }
    const command = appiumCommandForModality(decision.modality.id);
    this.input.context.signal?.throwIfAborted();
    // Resolve text before announcing an actual command attempt.
    const text = command === "type" ? this.options.client.resolveTransitionValue(operation) : undefined;
    if (command === "type" && !text) throw new Error(`Transition ${operation.transition.id} requires a text value`);
    await this.recordAction(operation, decision.modality.id, { command, gesture: command }, () =>
      command === "tap" ? session.tap(targets[0]!.elementId) : session.setValue(targets[0]!.elementId, text!));
    this.input.context.signal?.throwIfAborted();
  }

  /** Performs the declared step chain of a touch TransitionMaterialization, one recorded action per step. */
  private async performTouch(
    operation: TransitionPlanOperation,
    decision: InputModalityDecision,
    touch: NativeTouch<Session>,
    session: Session,
    targets: readonly { elementId: string }[]
  ): Promise<void> {
    const materialization = decision.materialization!;
    for (const step of materialization.steps) {
      this.input.context.signal?.throwIfAborted();
      const stepTargets = step.locator ? await this.assertCount(session, touch.stepQuery(step, step.locator), 1) : targets;
      const meta = { command: step.kind === "move" ? "move" : "activate", gesture: touch.gesture(step), materializationId: materialization.id, stepId: step.id };
      await this.recordAction(operation, decision.modality.id, meta, () => touch.perform(session, step, stepTargets[0]!.elementId));
    }
    this.input.context.signal?.throwIfAborted();
  }

  async recordControlFlow(operation: Parameters<JourneyExecutorSession["recordControlFlow"]>[0]): Promise<void> {
    this.requireStarted();
    await this.observe({ execution: this.execution, stage: "control-flow-recorded", operation });
  }

  private async sessionForOperation(operation: JourneyPlanOperation): Promise<Session> {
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
    await this.options.verifyInstallation?.({ udid: device.udid, execution: this.execution, signal });
    signal?.throwIfAborted();
    return session;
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

  private async observe(observation: AppiumObservationOf<Session>): Promise<void> {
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
