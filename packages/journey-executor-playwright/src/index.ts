import { playwrightExecutorName } from "./name.js";
import type { JourneyInputAction } from "@openuji/journey-core";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContextOptions,
  type BrowserType,
  type JSHandle,
  type LaunchOptions,
  type Locator,
  type Page
} from "playwright";
import { type WebJourneyClient } from "@openuji/journey-platform-web";
import { keyboardTextEntryInputModalityId } from "@openuji/journey-execution-model";
import {
  executionDescriptor,
  type InputModalityDecision,
  type JourneyExecutor,
  type JourneyExecutorSession,
  type JourneyExecutorSessionInput,
  type JourneyExecutionContext,
  type JourneyExecutionDescriptor,
  type JourneyPlanOperation,
  type ResourceOwner,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "@openuji/journey-runner";
import { ensureChromiumInstalled } from "./browser-binary.js";
import { deepActiveElement, describeElement, describeFocusedObject, elementContainsNode, focusedObject, type PlaywrightTargetFocusStatus } from "./focus.js";
import type { PlaywrightExecutionObserver } from "./observers/contracts.js";
import { PlaywrightObserverDispatcher } from "./observers/playwright-observer-dispatcher.js";
import { defaultPlaywrightKeyboard, type PlaywrightKeyboard } from "./keyboard.js";
import { type PlaywrightTransientUi } from "./transient.js";
import { PlaywrightPathFinder, discoverTransition, type PlaywrightDiscovery } from "./discovery.js";
import { assertPlaywrightLocator, toPlaywrightObservationLocator, validatePlaywrightBindings } from "./locators.js";
import {
  PlaywrightStepPerformer,
  playwrightPerformsModality,
  validatePlaywrightMaterializations,
  type PlaywrightActivatedTarget,
  type PlaywrightCommandRecorder,
  type PlaywrightPointerState
} from "./materialization.js";

export { playwrightObservationContract } from "./observation-contract.js";
export { deepActiveElement, describeElement, describeFocusedObject, elementContainsNode, focusedObject };
export type { PlaywrightTargetFocusStatus };
export { PlaywrightPathFinder, boundLocator, discoverTransition } from "./discovery.js";
export type { DiscoverTransitionInput, PlaywrightDiscovery, PlaywrightFoundPath, PlaywrightPathFinderOptions } from "./discovery.js";
export { defaultPlaywrightKeyboard, parsePlaywrightKeyboard, resolveKey } from "./keyboard.js";
export type { PlaywrightKeyBinding, PlaywrightKeyboard } from "./keyboard.js";
export { noPlaywrightTransientUi, parsePlaywrightTransientUi, playwrightTransientUiPresent } from "./transient.js";
export type { PlaywrightTransientObject, PlaywrightTransientUi } from "./transient.js";
export {
  assertPlaywrightLocator,
  toPlaywrightLocator,
  toPlaywrightObservationLocator,
  validatePlaywrightBindings,
  validatePlaywrightLocator
} from "./locators.js";
export type { LocatorRoot } from "./locators.js";
export {
  PlaywrightStepPerformer,
  playwrightPerformsModality,
  playwrightShortcutExtension,
  validatePlaywrightMaterializations
} from "./materialization.js";
export type {
  PlaywrightCommandRecorder,
  PlaywrightPointerState,
  PlaywrightRecordedCommand,
  PlaywrightStepCommand,
  PlaywrightStepPerformerOptions
} from "./materialization.js";
export type {
  PlaywrightExecutionObserver,
  PlaywrightJourneyObserver,
  PlaywrightObserverExecutionStartedInput,
  PlaywrightOperationObservation
} from "./observers/contracts.js";
export type PlaywrightExecutorOptions = Readonly<{
  client: WebJourneyClient;
  executionObservers?: readonly PlaywrightExecutionObserver[];
  browser?: Browser;
  headless?: boolean;
  launchOptions?: LaunchOptions;
  contextOptions?: BrowserContextOptions;
  browserType?: Pick<BrowserType, "launch">;
  assertionTimeoutMs?: number;
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
  /** Keys for Operability move kinds and activation; defaults to defaultPlaywrightKeyboard. */
  keyboard?: PlaywrightKeyboard;
  /** Interface that expires on its own (toasts); focus walks start only once none is present. */
  transientUi?: PlaywrightTransientUi;
}>;

const defaultAssertionTimeoutMs = 30_000;

export { playwrightExecutorName };

export function playwrightSessionKey(operation: JourneyPlanOperation): string {
  return JSON.stringify([operation.actorId, operation.touchpointId]);
}

export function playwrightExecutor(options: PlaywrightExecutorOptions): JourneyExecutor {
  return createPlaywrightExecutor(options);
}

/**
 * The executor in discovery mode, for `journey-mesh discover` only: a transition without a declared
 * materialization is reached by a measured walk instead of failing, taken, and reported. A test run
 * uses `playwrightExecutor`, which never discovers.
 */
export function playwrightDiscoveryExecutor(options: PlaywrightExecutorOptions, discovery: PlaywrightDiscovery): JourneyExecutor {
  return createPlaywrightExecutor(options, discovery);
}

function createPlaywrightExecutor(options: PlaywrightExecutorOptions, discovery?: PlaywrightDiscovery): JourneyExecutor {
  const configured = freezePlaywrightOptions(options);
  return Object.freeze({
    name: playwrightExecutorName,
    version: "0.1.0",
    describeOperation(operation) {
      if (operation.kind === "state") validatePlaywrightBindings(operation.target.bindings);
      if (operation.kind === "transition" && operation.activation.requiredInputModalityProfiles.length) {
        validatePlaywrightBindings(operation.activation.bindings);
      }
      if (operation.kind === "transition") validatePlaywrightMaterializations(operation, configured.keyboard ?? defaultPlaywrightKeyboard);
      return Object.freeze({ name: playwrightExecutorName, version: "0.1.0" });
    },
    createSession(input) {
      return new PlaywrightExecutorSession(input, configured, discovery);
    }
  });
}

function freezePlaywrightOptions(options: PlaywrightExecutorOptions): PlaywrightExecutorOptions {
  return Object.freeze({
    ...options,
    ...(options.launchOptions ? { launchOptions: freezeConfigValue(options.launchOptions) } : {}),
    ...(options.contextOptions ? { contextOptions: freezeConfigValue(options.contextOptions) } : {}),
    executionObservers: Object.freeze([...(options.executionObservers ?? [])])
  });
}

function freezeConfigValue<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeConfigValue)) as T;
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, freezeConfigValue(item)])
    )) as T;
  }
  return value;
}

type RecordedCheckTarget =
  | Readonly<{ kind: "element"; page: Page; handle: JSHandle<Element>; dispose(): Promise<void> }>
  | Readonly<{ kind: "unknown"; reason: string }>;

class PlaywrightExecutorSession implements JourneyExecutorSession {
  private actionSequence = 0;
  private readonly pointers = new WeakMap<Page, PlaywrightPointerState>();
  /** One page per actor and touchpoint, shared by concurrent requests. */
  private readonly pages = new Map<string, Promise<Page>>();
  private readonly checkTargetIds: ReadonlySet<string>;
  private readonly checkTargets = new Map<string, RecordedCheckTarget>();
  private browser?: Browser;
  private readonly resources: ResourceOwner;
  private readonly context: JourneyExecutionContext;
  private readonly execution: JourneyExecutionDescriptor;
  private readonly observers: PlaywrightObserverDispatcher;

  constructor(
    input: JourneyExecutorSessionInput,
    private readonly options: PlaywrightExecutorOptions,
    /** Set only by `playwrightDiscoveryExecutor`. */
    private readonly discovery?: PlaywrightDiscovery
  ) {
    this.resources = input.resources;
    this.context = input.context;
    this.execution = executionDescriptor(input.context);
    this.checkTargetIds = new Set((this.execution.plan.checks ?? []).flatMap((check) => check.target ? [check.target] : []));
    this.observers = new PlaywrightObserverDispatcher(options.executionObservers ?? [], this.execution, input.context.observerDispatch);
  }

  async start(): Promise<void> {
    await this.observers.executionStarted();
    // A caller-supplied browser belongs to the caller and is never closed here.
    this.browser = this.options.browser ??
      await this.resources.acquire("Playwright browser", () => launchBrowser(this.options), (browser) => browser.close());
    this.context.signal?.throwIfAborted();
  }

  async openEntry(operation: JourneyPlanOperation): Promise<void> {
    this.requireStarted();
    const target = this.options.client.resolveEntry(operation);
    const page = await this.pageForOperation(operation);
    this.context.signal?.throwIfAborted();
    await page.goto(target.url, { waitUntil: "domcontentloaded" });
    this.context.signal?.throwIfAborted();
  }

  async assertState(operation: StatePlanOperation): Promise<void> {
    const page = await this.pageForOperation(operation);
    const locator = await toPlaywrightObservationLocator(page, operation.target.bindings);
    await assertPlaywrightLocator(locator, operation.target.expectedMatchCount, {
      timeoutMs: this.options.assertionTimeoutMs ?? defaultAssertionTimeoutMs,
      signal: this.context.signal
    });
    this.context.signal?.throwIfAborted();
    await this.observers.observe({
      execution: this.execution,
      expectedMatchCount: operation.target.expectedMatchCount,
      locator,
      operation,
      page,
      targetFocus: (operationId) => this.checkTargetFocus(page, operationId),
      stage: "state-asserted"
    });
  }

  /**
   * Performs the declared materialization the input mode selected, step by step. Keyboard and pointer
   * transitions have no other path. Producer text entry types at the current focus after its
   * optional focus moves. Whether the transition was taken is checked by the next State operation.
   */
  async performTransition(
    operation: TransitionPlanOperation,
    decision?: InputModalityDecision
  ): Promise<void> {
    this.requireStarted();
    if (!decision) {
      if (operation.activation.requiredInputModalityProfiles.length > 0) {
        throw new Error(`Transition ${operation.transition.id} requires an input modality decision`);
      }
      this.recordNoInputTarget(operation.id);
      await this.observers.observe({ execution: this.execution, operation, stage: "transition-completed" });
      return;
    }
    const modalityId = decision.modality.id;
    if (!playwrightPerformsModality(modalityId)) throw new Error(`Playwright executor does not support input modality ${modalityId}`);
    const textEntry = modalityId === keyboardTextEntryInputModalityId;
    // The runner resolved the decision against the model: the materialization is declared and goes through `modalityId`.
    const materialization = decision.materialization;
    const discovery = this.discovery;
    // Rediscovery measures a new path where the model declares one; a test run never does.
    const declared = discovery?.rediscover ? undefined : materialization;
    if (!declared && !textEntry && !discovery) {
      throw new Error(`Transition ${operation.transition.id}: Playwright performs ${modalityId} only through a declared TransitionMaterialization, and the input mode selected none`);
    }
    const page = await this.pageForOperation(operation);
    const locator = await toPlaywrightObservationLocator(page, operation.activation.bindings);
    await assertPlaywrightLocator(locator, 1, {
      timeoutMs: this.options.assertionTimeoutMs ?? defaultAssertionTimeoutMs,
      signal: this.context.signal
    });
    this.context.signal?.throwIfAborted();
    await this.observers.observe({
      execution: this.execution,
      decision,
      expectedMatchCount: 1,
      locator,
      operation,
      page,
      stage: "transition-ready"
    });
    const text = textEntry ? this.options.client.resolveTransitionValue(operation) : undefined;
    if (textEntry && !text) throw new Error(`Transition ${operation.transition.id}: text entry requires a transition text value`);
    this.context.signal?.throwIfAborted();
    const performerOptions = {
      page,
      keyboard: this.options.keyboard ?? defaultPlaywrightKeyboard,
      transientUi: this.options.transientUi,
      pointer: this.pointerState(page),
      record: (command: Parameters<PlaywrightCommandRecorder>[0], work: Parameters<PlaywrightCommandRecorder>[1]) => this.recordCommand(operation, decision, command, work),
      timeoutMs: this.options.assertionTimeoutMs ?? defaultAssertionTimeoutMs,
      signal: this.context.signal,
      ...this.activationTracker(operation.id, page, locator)
    };
    const performer = new PlaywrightStepPerformer(performerOptions);
    if (discovery && !declared) {
      await discoverTransition({
        operation, decision, target: locator, ...(text ? { text } : {}), discovery, performer,
        finder: new PlaywrightPathFinder(performerOptions, discovery),
        ...(materialization ? { replaces: materialization.id } : {})
      });
      this.context.signal?.throwIfAborted();
      return;
    }
    if (declared) await performer.perform(declared);
    if (textEntry) await performer.typeAtFocus(locator, text!, `Transition ${operation.transition.id}`, declared?.id);
    this.finishCheckTarget(operation.id);
    if (discovery) {
      await discovery.record({
        inputModeId: decision.inputModeId, operationId: operation.id, transitionId: operation.transition.id,
        ...(operation.transition.label ? { transitionLabel: operation.transition.label } : {}),
        modalityId, status: "declared"
      });
    }
    this.context.signal?.throwIfAborted();
  }

  private async recordCommand(
    operation: TransitionPlanOperation,
    decision: InputModalityDecision,
    command: Parameters<PlaywrightCommandRecorder>[0],
    work: Parameters<PlaywrightCommandRecorder>[1]
  ): Promise<void> {
    let gesture: string | undefined;
    const action: JourneyInputAction = Object.freeze({
      id: `${this.execution.executionId}/action/${this.actionSequence++}`,
      runId: this.execution.runId, executionId: this.execution.executionId,
      inputModeId: this.execution.inputMode.id, operationId: operation.id,
      modalityId: decision.modality.id, command: command.command,
      ...(command.materializationId ? { materializationId: command.materializationId } : {}),
      ...(command.stepId ? { stepId: command.stepId } : {}),
      unit: "adapter-command", status: "attempted"
    });
    await this.observers.action(action);
    try {
      await work((value) => { gesture = value; });
    } catch (error) {
      await this.observers.action({
        ...action, ...(gesture ? { gesture } : {}), status: "failed",
        error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) }
      });
      throw error;
    }
    await this.observers.action({ ...action, ...(gesture ? { gesture } : {}), status: "completed" });
    this.context.signal?.throwIfAborted();
  }

  private pointerState(page: Page): PlaywrightPointerState {
    const existing = this.pointers.get(page);
    if (existing) return existing;
    const created: PlaywrightPointerState = {};
    this.pointers.set(page, created);
    return created;
  }

  async recordControlFlow(operation: Parameters<JourneyExecutorSession["recordControlFlow"]>[0]): Promise<void> {
    this.requireStarted();
    await this.observers.observe({ execution: this.execution, operation, stage: "control-flow-recorded" });
  }

  private async pageForOperation(operation: JourneyPlanOperation): Promise<Page> {
    const browser = this.requireStarted();
    const key = playwrightSessionKey(operation);
    const existing = this.pages.get(key);
    if (existing) return existing;
    const opening = this.openPage(browser, operation, key);
    this.pages.set(key, opening);
    return opening;
  }

  /** The scope disposes the page, then its context (which writes the HAR), then the browser. */
  private async openPage(browser: Browser, operation: JourneyPlanOperation, key: string): Promise<Page> {
    const owner = `${operation.actorId} on ${operation.touchpointId}`;
    const context = await this.resources.acquire(
      `Playwright context for ${owner}`,
      () => browser.newContext(this.contextOptions(key)),
      (context) => context.close()
    );
    if (this.options.actionTimeoutMs) context.setDefaultTimeout(this.options.actionTimeoutMs);
    if (this.options.navigationTimeoutMs) context.setDefaultNavigationTimeout(this.options.navigationTimeoutMs);
    return this.resources.acquire(`Playwright page for ${owner}`, () => context.newPage(), (page) => page.close());
  }

  private contextOptions(key: string): BrowserContextOptions | undefined {
    const contextOptions = this.options.contextOptions;
    if (!contextOptions?.recordHar) return contextOptions;
    // Closing a context writes its HAR. A shared path lets a later input mode
    // (or another actor) replace the evidence from an earlier failure.
    const { path, ...recordHar } = contextOptions.recordHar;
    const scope = createHash("sha256").update(JSON.stringify([this.execution.runId, this.execution.executionId, key])).digest("hex").slice(0, 16);
    const extension = extname(path);
    return { ...contextOptions, recordHar: { ...recordHar, path: join(dirname(path), `${basename(path, extension)}.${scope}${extension}`) } };
  }

  private recordNoInputTarget(operationId: string): void {
    if (!this.checkTargetIds.has(operationId)) return;
    this.checkTargets.set(operationId, { kind: "unknown", reason: "the target operation had no UI activation" });
  }

  private activationTracker(operationId: string, page: Page, activationLocator: Locator) {
    if (!this.checkTargetIds.has(operationId)) return {};
    return {
      activationLocator,
      onActivated: (target: PlaywrightActivatedTarget) => this.recordCheckTarget(operationId, page, target)
    };
  }

  private async recordCheckTarget(operationId: string, page: Page, target: PlaywrightActivatedTarget): Promise<void> {
    const existing = this.checkTargets.get(operationId);
    if (existing) {
      if (existing.kind === "element") await existing.dispose();
      if (target.kind === "element") await target.handle.dispose().catch(() => {});
      this.checkTargets.set(operationId, {
        kind: "unknown",
        reason: "the target operation performed multiple activation steps; activation target is ambiguous"
      });
      return;
    }
    if (target.kind === "unknown") {
      this.checkTargets.set(operationId, target);
      return;
    }
    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      if (!page.isClosed()) await target.handle.dispose().catch(() => {});
    };
    this.resources.defer(`Playwright check target for ${operationId}`, dispose);
    this.checkTargets.set(operationId, { kind: "element", page, handle: target.handle, dispose });
  }

  private finishCheckTarget(operationId: string): void {
    if (this.checkTargetIds.has(operationId) && !this.checkTargets.has(operationId)) {
      this.checkTargets.set(operationId, { kind: "unknown", reason: "the target operation performed no activation step" });
    }
  }

  private async checkTargetFocus(page: Page, operationId: string): Promise<PlaywrightTargetFocusStatus> {
    const recorded = this.checkTargets.get(operationId);
    if (!recorded) return { status: "unknown", reason: `target operation ${operationId} has no recorded activation target` };
    if (recorded.kind === "unknown") return { status: "unknown", reason: recorded.reason };
    if (recorded.page !== page) return { status: "unknown", reason: `target operation ${operationId} ran on another page` };
    try {
      const connected = await recorded.handle.evaluate((element) => element.isConnected);
      if (!connected) return { status: "unknown", reason: "the element that performed the target operation is no longer in the document" };
      const focused = await page.evaluateHandle(focusedObject);
      try {
        if (await page.evaluate(elementContainsNode, [recorded.handle, focused] as const)) return { status: "focused" };
        const description = await focused.evaluate(describeElement) ?? "the document (no object has focus)";
        return { status: "not-focused", focused: description };
      } finally {
        await focused.dispose().catch(() => {});
      }
    } catch (error) {
      if (this.context.signal?.aborted) throw error;
      return { status: "unknown", reason: "the execution context of the element that performed the target operation was destroyed" };
    }
  }

  private requireStarted(): Browser {
    this.context.signal?.throwIfAborted();
    if (!this.browser) throw new Error(`Playwright executor execution ${this.context.executionId} is not started`);
    return this.browser;
  }
}

async function launchBrowser(options: PlaywrightExecutorOptions): Promise<Browser> {
  // Only the default chromium target is known here; a caller-supplied
  // browserType may point at a browser whose binary this package can't
  // install on its behalf.
  if (!options.browserType) await ensureChromiumInstalled();
  return (options.browserType ?? chromium).launch({ headless: options.headless ?? true, ...options.launchOptions });
}
