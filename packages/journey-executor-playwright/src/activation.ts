// Executor-local activation observation and retained element identity lifecycle.
// Observes browser input events and DOM/accessibility identity only — never infers application
// JavaScript causality or UJG semantics, and never changes how input steps are performed.
import type { ElementHandle, JSHandle, Locator, Page } from "playwright";
import { pointerInputModalityId, type JourneyPlan } from "@openuji/journey-execution-model";
import type { ResourceOwner } from "@openuji/journey-runner";
import { describeElement, elementContainsNode, focusedObject, type PlaywrightTargetFocusStatus } from "./focus.js";
import { toPlaywrightLocator } from "./locators.js";
import type { PlaywrightRecordedCommand } from "./materialization.js";

let activationCaptureSequence = 0;

const contextDestroyedPattern = /Execution context was destroyed|Cannot find context with specified id|Frame was detached/i;

type PlaywrightActivatedTarget =
  | Readonly<{ kind: "element"; handle: JSHandle<Element> }>
  | Readonly<{ kind: "unknown"; reason: string }>;

type RecordedCheckTarget =
  | Readonly<{ kind: "element"; page: Page; handle: JSHandle<Element>; dispose(): Promise<void> }>
  | Readonly<{ kind: "unknown"; reason: string }>;

type CaptureMode = "keyboard" | "pointer";
type CaptureReadOutcome = Readonly<{ target: PlaywrightActivatedTarget; cleaned: boolean }>;
type RawCaptureResult = { status: "element"; element: Element } | { status: "unknown"; reason: string };

export type ObserveActivationCommandInput = Readonly<{
  operationId: string;
  modalityId: string;
  page: Page;
  activationLocator: Locator;
  command: PlaywrightRecordedCommand;
}>;

export type PlaywrightActivationTrackerInput = Readonly<{
  plan: Pick<JourneyPlan, "checks">;
  resources: ResourceOwner;
  signal?: AbortSignal;
}>;

/**
 * Tracks actual activated element identity for plan-check target operations within one execution
 * session, scoping temporary capture instrumentation and retained handle disposal to the session.
 */
export class PlaywrightActivationTracker {
  private readonly checkTargetIds: ReadonlySet<string>;
  private readonly targets = new Map<string, RecordedCheckTarget>();

  constructor(private readonly input: PlaywrightActivationTrackerInput) {
    this.checkTargetIds = new Set((input.plan.checks ?? []).flatMap((check) => check.target ? [check.target] : []));
  }

  recordNoInput(operationId: string): void {
    if (!this.checkTargetIds.has(operationId)) return;
    this.targets.set(operationId, { kind: "unknown", reason: "the target operation had no UI activation" });
  }

  async observeCommand(input: ObserveActivationCommandInput, action: () => Promise<void>): Promise<void> {
    if (!this.checkTargetIds.has(input.operationId) || input.command.command === "move") {
      await action();
      return;
    }
    if (input.command.command === "shortcut") {
      await action();
      await this.recordTarget(input.operationId, input.page, { kind: "unknown", reason: "the target operation was performed by a shortcut" });
      return;
    }
    if (input.command.command === "text-entry") {
      await action();
      await this.recordTarget(input.operationId, input.page, { kind: "unknown", reason: "the target operation was performed by text entry" });
      return;
    }
    const mode: CaptureMode = input.modalityId === pointerInputModalityId ? "pointer" : "keyboard";
    const candidateLocator = input.command.locator
      ? await toPlaywrightLocator(input.page, input.command.locator)
      : input.activationLocator;
    const captured = await withActivationCapture(input.page, mode, candidateLocator, this.input.signal, action);
    await this.recordTarget(input.operationId, input.page, captured);
  }

  finishTransition(operationId: string): void {
    if (this.checkTargetIds.has(operationId) && !this.targets.has(operationId)) {
      this.targets.set(operationId, { kind: "unknown", reason: "the target operation performed no activation step" });
    }
  }

  async checkTargetFocus(page: Page, operationId: string): Promise<PlaywrightTargetFocusStatus> {
    const recorded = this.targets.get(operationId);
    if (!recorded) return { status: "unknown", reason: `target operation ${operationId} has no recorded activation target` };
    if (recorded.kind === "unknown") return { status: "unknown", reason: recorded.reason };
    if (recorded.page !== page) return { status: "unknown", reason: `target operation ${operationId} ran on another page` };
    try {
      return await verifyRetainedHandleFocus(page, recorded.handle);
    } catch (error) {
      if (this.input.signal?.aborted) throw error;
      return focusReadFailure(error);
    }
  }

  private async recordTarget(operationId: string, page: Page, target: PlaywrightActivatedTarget): Promise<void> {
    const existing = this.targets.get(operationId);
    if (existing) {
      if (existing.kind === "element") await existing.dispose();
      if (target.kind === "element") await target.handle.dispose().catch(() => {});
      this.targets.set(operationId, {
        kind: "unknown",
        reason: "the target operation performed multiple activation steps; activation target is ambiguous"
      });
      return;
    }
    if (target.kind === "unknown") {
      this.targets.set(operationId, target);
      return;
    }
    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      if (!page.isClosed()) await target.handle.dispose().catch(() => {});
    };
    this.input.resources.defer(`Playwright check target for ${operationId}`, dispose);
    this.targets.set(operationId, { kind: "element", page, handle: target.handle, dispose });
  }
}

async function verifyRetainedHandleFocus(page: Page, handle: JSHandle<Element>): Promise<PlaywrightTargetFocusStatus> {
  const connected = await handle.evaluate((element) => element.isConnected);
  if (!connected) return { status: "unknown", reason: "the element that performed the target operation is no longer in the document" };
  const focused = await page.evaluateHandle(focusedObject);
  try {
    if (await page.evaluate(elementContainsNode, [handle, focused] as const)) return { status: "focused" };
    const description = await focused.evaluate(describeElement) ?? "the document (no object has focus)";
    return { status: "not-focused", focused: description };
  } finally {
    await focused.dispose().catch(() => {});
  }
}

/**
 * Scoped instrumentation lifecycle for one activation step: acquires candidate handles, installs
 * temporary listeners, runs the input dispatch with its original error semantics, reads evidence,
 * and cleans up listeners and handles in `finally`. Only evidence-acquisition errors become
 * `unknown`; input-dispatch failures and cancellation propagate unchanged.
 */
async function withActivationCapture(
  page: Page,
  mode: CaptureMode,
  candidateLocator: Locator,
  signal: AbortSignal | undefined,
  action: () => Promise<void>
): Promise<PlaywrightActivatedTarget> {
  let candidates: ElementHandle[] = [];
  let slot: string | undefined;
  let pageCleaned = false;
  let setupFailure: PlaywrightActivatedTarget | undefined;
  try {
    try {
      candidates = await candidateLocator.elementHandles();
      slot = `__journeyMeshActivation_${++activationCaptureSequence}`;
      await installCapture(page, mode, slot);
    } catch (error) {
      if (signal?.aborted) throw error;
      setupFailure = unknownCaptureFailure(error);
    }
    await action();
    if (setupFailure || !slot) return setupFailure ?? { kind: "unknown", reason: "activation capture did not initialize" };
    const captured = await readCapture(page, mode, slot, candidates, signal);
    pageCleaned = captured.cleaned;
    return captured.target;
  } finally {
    if (slot && !pageCleaned) await cleanupCaptureSlot(page, slot);
    await disposeHandles(candidates);
  }
}

function installCapture(page: Page, mode: CaptureMode, slot: string): Promise<void> {
  return mode === "pointer" ? installPointerCapture(page, slot) : installKeyboardCapture(page, slot);
}

/**
 * Evaluate the captured page-side interaction events (`keydown`/`keyup`/`click` or
 * `mousedown`/`mouseup`/`click`) against candidate control handles. The evaluator runs inside
 * the installed page closure so `tsx`/`esbuild` helpers never leak into browser serialization.
 */
async function readCapture(
  page: Page,
  mode: CaptureMode,
  slot: string,
  candidates: readonly ElementHandle[],
  signal: AbortSignal | undefined
): Promise<CaptureReadOutcome> {
  try {
    const outcome = await page.evaluateHandle(
      ({ slot, candidates, mode }): RawCaptureResult => {
        const bag = window as unknown as Record<string, { read(list: Node[]): RawCaptureResult }>;
        const record = bag[slot];
        return record ? record.read(candidates as Node[]) : { status: "unknown", reason: `no ${mode} activation capture was found` };
      },
      { slot, candidates, mode }
    );
    return { target: await extractCaptureResult(outcome), cleaned: true };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { target: unknownCaptureFailure(error), cleaned: false };
  }
}

const keyboardCaptureScript = `(slot, getFocused) => {
  const events = [];
  const domReceiver = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.length > 0 ? path[0] : event.target;
  };
  const onKeyDown = (event) => { events.push({ type: "keydown", domTarget: domReceiver(event), focused: getFocused() }); };
  const onKeyUp = (event) => { events.push({ type: "keyup", domTarget: domReceiver(event), focused: getFocused() }); };
  const onClick = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    events.push({ type: "click", path, focused: getFocused() });
  };
  const cleanup = () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("click", onClick, true);
    delete window[slot];
  };
  const read = (candidates) => {
    cleanup();
    const candidateSet = new Set(candidates);
    const matchNode = (node) => {
      if (!(node instanceof Element)) return null;
      const matches = [];
      for (let cur = node; cur; cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null)) {
        if (cur instanceof Element && candidateSet.has(cur)) matches.push(cur);
      }
      return matches.length === 1 ? matches[0] : matches.length > 1 ? "ambiguous" : null;
    };
    const matchPath = (path) => {
      const matches = [...new Set(path.filter((node) => node instanceof Element && candidateSet.has(node)))];
      return matches.length === 1 ? matches[0] : matches.length > 1 ? "ambiguous" : null;
    };
    let target;
    let domTarget;
    let hasDomTarget = false;
    let confirmedClick = false;
    let sawKeyUp = false;
    for (const event of events) {
      if (event.type === "keydown") {
        if (!(event.focused instanceof Element)) return { status: "unknown", reason: "no focused element received keyboard activation" };
        const found = matchNode(event.focused);
        if (found === null) return { status: "unknown", reason: "focused element at keyboard activation did not match the transition's activation control" };
        if (found === "ambiguous") return { status: "unknown", reason: "keyboard activation matched multiple activation controls" };
        if (target && target !== found) return { status: "unknown", reason: "keyboard activation target changed during keydown" };
        if (hasDomTarget && domTarget !== event.domTarget) return { status: "unknown", reason: "keyboard activation DOM event receiver changed during keydown" };
        target = found;
        domTarget = event.domTarget;
        hasDomTarget = true;
      } else if (event.type === "click") {
        if (!target) return { status: "unknown", reason: "keyboard activation click occurred without a matching keydown" };
        if (matchPath(event.path) !== target) return { status: "unknown", reason: "keyboard activation target changed during click" };
        if (matchNode(event.focused) !== target) return { status: "unknown", reason: "keyboard activation target changed before click" };
        confirmedClick = true;
      } else if (!confirmedClick) {
        if (!target || matchNode(event.focused) !== target) return { status: "unknown", reason: "keyboard activation target changed before keyup" };
        if (event.domTarget !== domTarget) return { status: "unknown", reason: "keyboard activation DOM event receiver changed before keyup" };
        sawKeyUp = true;
      }
    }
    if (!target) return { status: "unknown", reason: "no keyboard activation event reached the document" };
    if (!confirmedClick && !sawKeyUp) return { status: "unknown", reason: "keyboard activation did not complete on the activation control" };
    return { status: "element", element: target };
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("click", onClick, true);
  window[slot] = { cleanup, read };
}`;

const pointerCaptureScript = `(slot) => {
  const events = [];
  const record = (type) => (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    events.push({ type, path });
  };
  const onDown = record("mousedown");
  const onUp = record("mouseup");
  const onClick = record("click");
  const cleanup = () => {
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("mouseup", onUp, true);
    window.removeEventListener("click", onClick, true);
    delete window[slot];
  };
  const read = (candidates) => {
    cleanup();
    const candidateSet = new Set(candidates);
    const matchPath = (path) => {
      const matches = [...new Set(path.filter((node) => node instanceof Element && candidateSet.has(node)))];
      return matches.length === 1 ? matches[0] : matches.length > 1 ? "ambiguous" : null;
    };
    let target;
    let sawUp = false;
    for (const event of events) {
      const found = matchPath(event.path);
      if (event.type === "mousedown") {
        if (found === null) return { status: "unknown", reason: "pointer activation did not hit the transition's activation control" };
        if (found === "ambiguous") return { status: "unknown", reason: "pointer activation matched multiple activation controls" };
        if (target && target !== found) return { status: "unknown", reason: "pointer activation target changed during mousedown" };
        target = found;
      } else if (!target || found !== target) {
        return { status: "unknown", reason: event.type === "mouseup" ? "pointer activation target changed between mousedown and mouseup" : "pointer activation target changed during click" };
      } else if (event.type === "mouseup") {
        sawUp = true;
      }
    }
    if (!target) return { status: "unknown", reason: "no pointer activation event reached the document" };
    if (!sawUp) return { status: "unknown", reason: "pointer release did not reach the document" };
    return { status: "element", element: target };
  };
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("mouseup", onUp, true);
  window.addEventListener("click", onClick, true);
  window[slot] = { cleanup, read };
}`;

/**
 * Install keyboard activation capture (`keydown`, `keyup`, `click`). Actual DOM event receivers
 * (`domTarget` / `path`) remain distinct from accessibility-focused objects (`focused`) so
 * `aria-activedescendant` controls verify cleanly without conflating the two.
 */
async function installKeyboardCapture(page: Page, slot: string): Promise<void> {
  await page.evaluate(`(${keyboardCaptureScript})(${JSON.stringify(slot)}, ${focusedObject})`);
}

/** Install pointer activation capture (`mousedown`, `mouseup`, `click`). */
async function installPointerCapture(page: Page, slot: string): Promise<void> {
  await page.evaluate(`(${pointerCaptureScript})(${JSON.stringify(slot)})`);
}

async function extractCaptureResult(outcome: JSHandle<RawCaptureResult>): Promise<PlaywrightActivatedTarget> {
  try {
    const unknownReason = await outcome.evaluate((value) => value.status === "element" ? null : value.reason);
    if (unknownReason !== null) return { kind: "unknown", reason: unknownReason };
    const handle = await outcome.getProperty("element") as JSHandle<Element>;
    return { kind: "element", handle };
  } finally {
    await outcome.dispose().catch(() => {});
  }
}

function isContextDestroyedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return contextDestroyedPattern.test(message);
}

function unknownCaptureFailure(error: unknown): PlaywrightActivatedTarget {
  if (isContextDestroyedError(error)) {
    return { kind: "unknown", reason: "the execution context was destroyed during activation" };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "unknown", reason: `failed to read activation target: ${message}` };
}

function focusReadFailure(error: unknown): PlaywrightTargetFocusStatus {
  if (isContextDestroyedError(error)) {
    return { status: "unknown", reason: "the execution context of the element that performed the target operation was destroyed" };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: "unknown", reason: `failed to verify focus on the target element: ${message}` };
}

async function cleanupCaptureSlot(page: Page, slot: string): Promise<void> {
  if (page.isClosed()) return;
  await page.evaluate((name) => {
    (window as unknown as Record<string, { cleanup?(): void }>)[name]?.cleanup?.();
  }, slot).catch(() => {});
}

async function disposeHandles(handles: readonly ElementHandle[]): Promise<void> {
  await Promise.all(handles.map((handle) => handle.dispose().catch(() => {})));
}
