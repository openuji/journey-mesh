import { playwrightExecutorName } from "./name.js";
import type { JourneyInputAction } from "@journey-mesh/core";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContextOptions,
  type BrowserType,
  type LaunchOptions,
  type Locator,
  type Page
} from "playwright";
import { type WebJourneyClient } from "@journey-mesh/platform-web";
import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import type { MaterialisingExecutor } from "@journey-mesh/plugin";
import {
  executionDescriptor,
  type EntryTarget,
  type InputModalityDecision,
  type JourneyExecutor,
  type JourneyExecutorSession,
  type JourneyExecutorSessionInput,
  type JourneySessionContext,
  type RequiredMovement,
  type ResourceOwner,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "@journey-mesh/runner";
import { PlaywrightActivationTracker } from "./activation.js";
import { withObservedAttempt, type PlaywrightAttempt } from "./attempt.js";
import { ensureChromiumInstalled } from "./browser-binary.js";
import type { PlaywrightTargetFocusStatus } from "./focus.js";
import type { PlaywrightExecutionObserver } from "./observers/contracts.js";
import { PlaywrightObserverDispatcher } from "./observers/playwright-observer-dispatcher.js";
import { defaultPlaywrightKeyboard, type PlaywrightKeyboard } from "./keyboard.js";
import { type PlaywrightTransientUi } from "./transient.js";
import { assertPlaywrightLocator, toPlaywrightObservationLocator, validatePlaywrightBindings } from "./locators.js";
import { PlaywrightMaterialisationProvider, type ConfiguredPolicy, type PageReads, type PlaywrightPages } from "./materialisation/provider.js";
import {
  PlaywrightStepPerformer,
  playwrightEstablishesStart,
  playwrightPerformsModality,
  validatePlaywrightMaterialization,
  validatePlaywrightMaterializations,
  type PlaywrightCommandRecorder,
  type PlaywrightPointerState
} from "./materialization.js";

export { playwrightObservationContract } from "./observation-contract.js";
export type { PlaywrightTargetFocusStatus };
export { defaultPlaywrightKeyboard, parsePlaywrightKeyboard, resolveKey } from "./keyboard.js";
export type { PlaywrightKeyBinding, PlaywrightKeyboard } from "./keyboard.js";
export { noPlaywrightTransientUi, parsePlaywrightTransientUi, playwrightTransientUiPresent } from "./transient.js";
export type { PlaywrightTransientObject, PlaywrightTransientUi } from "./transient.js";
export {
  assertPlaywrightLocator,
  boundLocator,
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

export function playwrightSessionKey(operation: EntryTarget): string {
  return JSON.stringify([operation.actorId, operation.touchpointId]);
}

export function playwrightExecutor(options: PlaywrightExecutorOptions): JourneyExecutor {
  return createPlaywrightExecutor(options);
}

/** The executor of a test run, and a provider that derives ways of taking movements on the pages of its latest session. */
export function playwrightMaterialisingExecutor(options: PlaywrightExecutorOptions, policy: ConfiguredPolicy, reads: PageReads = {}): MaterialisingExecutor {
  const executor = createPlaywrightExecutor(options);
  let session: PlaywrightExecutorSession | undefined;
  const pages: PlaywrightPages = {
    async pageFor(operation) {
      if (!session) throw new Error("Materialisations are derived in a running session");
      return session.pageFor(operation);
    }
  };
  return Object.freeze({
    executor: Object.freeze({ ...executor, createSession: (input: JourneyExecutorSessionInput) => session = executor.createSession(input) }),
    provider: new PlaywrightMaterialisationProvider(policy, pages, reads)
  });
}

function createPlaywrightExecutor(options: PlaywrightExecutorOptions) {
  const configured = freezePlaywrightOptions(options);
  const keyboard = configured.keyboard ?? defaultPlaywrightKeyboard;
  return Object.freeze({
    name: playwrightExecutorName,
    version: "0.1.0",
    describeOperation(operation) {
      if (operation.kind === "state") validatePlaywrightBindings(operation.target.bindings);
      if (operation.kind === "transition") validatePlaywrightTransition(operation, keyboard);
      return Object.freeze({ name: playwrightExecutorName, version: "0.1.0" });
    },
    validateTransitionDecision(operation, decision) {
      validatePlaywrightTransitionDecision(operation, decision, keyboard);
    },
    establishesStart(_operation, materialization) {
      return playwrightEstablishesStart(materialization);
    },
    createSession(input) {
      return new PlaywrightExecutorSession(input, configured);
    }
  } satisfies JourneyExecutor);
}

/**
 * Validates the transition operation itself before any input mode is selected.
 * When `observation` is present, its bindings must be compilable by Playwright.
 * When `observation` is absent, at least one declared materialization
 * must be performable without an observable target (keyboard or pointer, not text entry).
 */
function validatePlaywrightTransition(operation: TransitionPlanOperation, keyboard: PlaywrightKeyboard): void {
  if (operation.interaction.kind !== "input") return;
  if (operation.observation) {
    validatePlaywrightBindings(operation.observation.bindings);
  } else {
    const canPerform = operation.interaction.materializations.some((item) =>
      playwrightPerformsModality(item.modality.id) && item.modality.id !== keyboardTextEntryInputModalityId
    );
    if (!canPerform) {
      const modalities = [...new Set(operation.interaction.materializations.map((item) => item.modality.id))].join(", ");
      throw new Error(`Transition ${operation.transition.id}: Playwright performs none of its TransitionMaterializations without an observable target (${modalities})`);
    }
  }
  validatePlaywrightMaterializations(operation, keyboard);
}

/** Validate an unresolved interaction requirement before materialisation (no open-plan bypass). */
export function validatePlaywrightRequirement(movement: RequiredMovement): void {
  if (movement.observation) { validatePlaywrightBindings(movement.observation.bindings); return; }
  if (movement.destination) validatePlaywrightBindings(movement.destination.bindings);
  const textEntryOnly = movement.requiredInputModalityProfiles.length > 0
    && movement.requiredInputModalityProfiles.every((item) => item.modalities.every((m) => m.id === keyboardTextEntryInputModalityId));
  if (textEntryOnly) throw new Error(`Transition ${movement.transition.id}: text entry requires an observable target`);
}

/**
 * Single authoritative capability check for performing `operation` under `decision`.
 * Reused by preflight (`validateOperations`), runtime runner validation (`validateTransitionDecision`),
 * and direct session calls (`performTransition`).
 */
function validatePlaywrightTransitionDecision(
  operation: TransitionPlanOperation,
  decision: InputModalityDecision,
  keyboard: PlaywrightKeyboard
): void {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  const modalityId = decision.modality.id;
  if (!playwrightPerformsModality(modalityId)) throw new Error(`Playwright executor does not support input modality ${modalityId}`);
  const textEntry = modalityId === keyboardTextEntryInputModalityId;
  if (textEntry && !operation.observation) throw new Error(`Transition ${operation.transition.id}: text entry requires an observable target`);
  for (const fallback of decision.fallbacks ?? []) validatePlaywrightMaterialization(fallback, keyboard);
  if (decision.materialization) { validatePlaywrightMaterialization(decision.materialization, keyboard); return; }
  if (!textEntry) {
    throw new Error(`Transition ${operation.transition.id}: Playwright performs ${modalityId} only through a declared TransitionMaterialization, and the input mode selected none`);
  }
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

/** An attempt nobody can continue after, so nothing is read from the page for it. */
const directAttempt: PlaywrightAttempt = { send: (_command, dispatch) => dispatch() };

type CommandContext = Readonly<{
  operation: TransitionPlanOperation;
  decision: InputModalityDecision;
  page: Page;
  observationLocator: Locator | undefined;
  attempt: PlaywrightAttempt;
}>;

class PlaywrightExecutorSession implements JourneyExecutorSession {
  private actionSequence = 0;
  private readonly pointers = new WeakMap<Page, PlaywrightPointerState>();
  /** One page per actor and touchpoint, shared by concurrent requests. */
  private readonly pages = new Map<string, Promise<Page>>();
  private readonly activations: PlaywrightActivationTracker;
  private browser?: Browser;
  private readonly resources: ResourceOwner;
  private readonly context: JourneySessionContext;
  private readonly keyboard: PlaywrightKeyboard;
  private readonly assertionTimeoutMs: number;
  /** Absent without a plan: nothing observes while materialisations are prepared. */
  private readonly observers?: PlaywrightObserverDispatcher;
  private readonly attempted = new Set<string>();

  constructor(
    input: JourneyExecutorSessionInput,
    private readonly options: PlaywrightExecutorOptions
  ) {
    this.resources = input.resources;
    this.context = input.context;
    this.keyboard = options.keyboard ?? defaultPlaywrightKeyboard;
    this.assertionTimeoutMs = options.assertionTimeoutMs ?? defaultAssertionTimeoutMs;
    this.activations = new PlaywrightActivationTracker({
      checks: input.context.plan?.checks ?? [],
      resources: input.resources,
      signal: input.context.signal
    });
    const { plan } = input.context;
    if (plan) this.observers = new PlaywrightObserverDispatcher(options.executionObservers ?? [], executionDescriptor({ ...input.context, plan }), input.context.observerDispatch);
  }

  async start(): Promise<void> {
    await this.observers?.executionStarted();
    // A caller-supplied browser belongs to the caller and is never closed here.
    this.browser = this.options.browser ??
      await this.resources.acquire("Playwright browser", () => launchBrowser(this.options), (browser) => browser.close());
    this.context.signal?.throwIfAborted();
  }

  async openEntry(operation: EntryTarget): Promise<void> {
    this.requireStarted();
    const target = this.options.client.resolveEntry(operation);
    const page = await this.openPageFor(operation);
    this.context.signal?.throwIfAborted();
    await page.goto(target.url, { waitUntil: "domcontentloaded" });
    this.context.signal?.throwIfAborted();
  }

  async assertState(operation: StatePlanOperation): Promise<void> {
    const { page, locator } = await this.locateState(operation);
    await this.observers?.observe({
      expectedMatchCount: operation.target.expectedMatchCount,
      locator,
      operation,
      page,
      targetFocus: (operationId) => this.activations.checkTargetFocus(page, operationId),
      stage: "state-asserted"
    });
  }

  async confirmState(operation: StatePlanOperation): Promise<void> {
    await this.locateState(operation);
  }

  private async locateState(operation: StatePlanOperation): Promise<{ page: Page; locator: Locator }> {
    const page = await this.openPageFor(operation);
    const locator = await toPlaywrightObservationLocator(page, operation.target.bindings);
    await assertPlaywrightLocator(locator, operation.target.expectedMatchCount, {
      timeoutMs: this.assertionTimeoutMs,
      signal: this.context.signal
    });
    this.context.signal?.throwIfAborted();
    return { page, locator };
  }

  /**
   * Performs the selected interaction against the original transition operation. Resolves and asserts
   * `operation.observation` when declared (required for text entry), emits `transition-ready`
   * (or `transition-continued` for a fallback), then performs prepared steps or text entry.
   * Whether the transition was taken is checked by the next State operation.
   */
  async performTransition(
    operation: TransitionPlanOperation,
    decision?: InputModalityDecision
  ): Promise<void> {
    this.requireStarted();
    if (!decision) {
      if (operation.interaction.kind === "input") {
        throw new Error(`Transition ${operation.transition.id} requires an input modality decision`);
      }
      this.activations.recordNoInput(operation.id);
      await this.observers?.observe({ operation, stage: "transition-completed" });
      return;
    }
    validatePlaywrightTransitionDecision(operation, decision, this.keyboard);
    const page = await this.openPageFor(operation);
    if (!decision.fallbacks) return this.attemptTransition(operation, decision, page, directAttempt);
    await withObservedAttempt(page, (attempt) => this.attemptTransition(operation, decision, page, attempt));
  }

  private async attemptTransition(operation: TransitionPlanOperation, decision: InputModalityDecision, page: Page, attempt: PlaywrightAttempt): Promise<void> {
    const textEntry = decision.modality.id === keyboardTextEntryInputModalityId;
    const materialization = decision.materialization;
    const locator = await this.observeTransitionReady(operation, decision, page);
    const text = textEntry ? this.resolveTransitionText(operation) : undefined;
    this.context.signal?.throwIfAborted();
    const performer = new PlaywrightStepPerformer({
      ...await this.pageFor(operation), pointer: this.pointerState(page),
      record: (command: Parameters<PlaywrightCommandRecorder>[0], work: Parameters<PlaywrightCommandRecorder>[1]) =>
        this.recordCommand({ operation, decision, page, observationLocator: locator, attempt }, command, work)
    });
    const typeText = () => performer.typeAtFocus(locator!, text!, `Transition ${operation.transition.id}`, materialization?.id);
    if (materialization) await performer.perform(materialization, textEntry ? typeText : undefined);
    else if (textEntry) await typeText();
    this.activations.finishTransition(operation.id);
    this.context.signal?.throwIfAborted();
  }

  private async observeTransitionReady(
    operation: TransitionPlanOperation,
    decision: InputModalityDecision,
    page: Page
  ): Promise<Locator | undefined> {
    const locator = operation.observation ? await toPlaywrightObservationLocator(page, operation.observation.bindings) : undefined;
    if (locator) {
      await assertPlaywrightLocator(locator, 1, { timeoutMs: this.assertionTimeoutMs, signal: this.context.signal });
    }
    this.context.signal?.throwIfAborted();
    if (this.attempted.has(operation.id)) {
      await this.observers?.observe({ decision, operation, stage: "transition-continued" });
      return locator;
    }
    this.attempted.add(operation.id);
    const base = { decision, operation, page, stage: "transition-ready" as const };
    await this.observers?.observe(locator ? { ...base, locator, expectedMatchCount: 1 } : base);
    return locator;
  }

  private resolveTransitionText(operation: TransitionPlanOperation): string {
    const text = this.options.client.resolveTransitionValue(operation);
    if (!text) throw new Error(`Transition ${operation.transition.id}: text entry requires a transition text value`);
    return text;
  }

  private async recordCommand(
    { operation, decision, page, observationLocator, attempt }: CommandContext,
    command: Parameters<PlaywrightCommandRecorder>[0],
    work: Parameters<PlaywrightCommandRecorder>[1]
  ): Promise<void> {
    let gesture: string | undefined;
    const action: JourneyInputAction = Object.freeze({
      id: `${this.context.executionId}/action/${this.actionSequence++}`,
      runId: this.context.runId, executionId: this.context.executionId,
      inputModeId: this.context.inputMode.id, operationId: operation.id,
      modalityId: decision.modality.id, command: command.command,
      ...(command.materializationId ? { materializationId: command.materializationId } : {}),
      ...(command.stepId ? { stepId: command.stepId } : {}),
      unit: "adapter-command", status: "attempted"
    });
    await this.observers?.action(action);
    try {
      await work(
        (value) => { gesture = value; },
        (dispatch) => this.activations.observeCommand(
          { operationId: operation.id, modalityId: decision.modality.id, page, observationLocator, command },
          () => attempt.send(command.command, dispatch)
        )
      );
    } catch (error) {
      await this.observers?.action({
        ...action, ...(gesture ? { gesture } : {}), status: "failed",
        error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) }
      });
      throw error;
    }
    await this.observers?.action({ ...action, ...(gesture ? { gesture } : {}), status: "completed" });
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
    await this.observers?.observe({ operation, stage: "control-flow-recorded" });
  }

  /** The page an operation is performed on, with what it is performed by. */
  async pageFor(operation: EntryTarget) {
    return {
      page: await this.openPageFor(operation), keyboard: this.keyboard, transientUi: this.options.transientUi,
      timeoutMs: this.assertionTimeoutMs, signal: this.context.signal
    };
  }

  private async openPageFor(operation: EntryTarget): Promise<Page> {
    const browser = this.requireStarted();
    const key = playwrightSessionKey(operation);
    const existing = this.pages.get(key);
    if (existing) return existing;
    const opening = this.openPage(browser, operation, key);
    this.pages.set(key, opening);
    return opening;
  }

  /** The scope disposes the page, then its context (which writes the HAR), then the browser. */
  private async openPage(browser: Browser, operation: EntryTarget, key: string): Promise<Page> {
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
    const scope = createHash("sha256").update(JSON.stringify([this.context.runId, this.context.executionId, key])).digest("hex").slice(0, 16);
    const extension = extname(path);
    return { ...contextOptions, recordHar: { ...recordHar, path: join(dirname(path), `${basename(path, extension)}.${scope}${extension}`) } };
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
