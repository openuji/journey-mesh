import { keyboardTextEntryInputModalityId } from "@openuji/journey-execution-model";
import {
  runJourney, withResourceScope,
  type ControlFlowPlanOperation, type InputModalityDecision, type JourneyExecutor, type JourneyInputMode, type JourneyPlan, type JourneyPlanOperation,
  type StatePlanOperation, type TransitionPlanOperation
} from "@openuji/journey-runner";
import {
  appiumExecutor, swipeDownMoveKindId, touchInputModalityId, touchTapInputModalityId,
  type AppiumOperationObservation, type AppiumSessionOptions
} from "../../src/index.js";
import { appiumIosExecutor, type IosAppiumOperationObservation } from "../../src/ios.js";

export type Platform = "android" | "ios";

const locator = { id: "field", role: "textbox", accessibleName: "Account", features: [], contexts: [] };
const binding = { id: "binding", surfaceId: "surface", eventId: "event", requiredInputModalityProfiles: [], locators: [locator] };
const vertex = { id: "state", type: "State" as const };
const base = { actorId: "actor", touchpointId: "touchpoint", entry: { id: "entry", stateId: "state" }, entryBinding: { id: "entry-binding", value: "application" } };
const state: StatePlanOperation = {
  ...base, id: "state", sequence: 0, kind: "state", state: vertex, surface: { id: "surface" },
  target: { expectedMatchCount: 1, bindings: [binding], observation: { stateId: "state", surfaceId: "surface", expectedMatchCount: 1, bindings: [binding] } }
};
const textEntry = { id: "text-entry", modalities: [{ id: keyboardTextEntryInputModalityId }] };
const touchTap = { id: "touch-tap", modalities: [{ id: touchTapInputModalityId }] };
const touchModality = { id: touchInputModalityId, label: "Touch" };
const touch = { id: "touch", modalities: [touchModality] };
const transition = (id: string, sequence: number, profiles: TransitionPlanOperation["activation"]["requiredInputModalityProfiles"]): TransitionPlanOperation => ({
  ...base, id, sequence, kind: "transition", transition: { id, from: "state", to: "state" }, from: vertex, to: vertex, surface: { id: "surface" },
  activation: { transitionId: id, eventId: "event", from: vertex, to: vertex, surfaceId: "surface", requiredInputModalityProfiles: profiles, bindings: [binding] },
  effects: []
});
const typed = transition("typed", 1, [textEntry]);
const tapped = transition("tapped", 2, [touchTap]);
const passThrough = transition("pass-through", 3, []);
const flow: ControlFlowPlanOperation = { ...base, id: "flow", sequence: 4, kind: "control-flow", transition: { id: "flow", from: "state", to: "state" } };
const refresh = {
  id: "urn:material:refresh", transitionId: "refresh", modality: touchModality,
  steps: [
    { id: "urn:step:refresh:1", kind: "move" as const, moveKind: { id: swipeDownMoveKindId, type: "move" as const }, locator },
    { id: "urn:step:refresh:2", kind: "activation" as const, locator }
  ]
};
const refreshed: TransitionPlanOperation = { ...transition("refresh", 1, [touch]), materializations: [refresh] };

const decide = (operation: TransitionPlanOperation): InputModalityDecision => {
  if (operation.id === "refresh") return { inputModeId: "mode", inputModalityProfile: touch, modality: touchModality, materialization: refresh };
  const profile = operation.id === "typed" ? textEntry : touchTap;
  return { inputModeId: "mode", inputModalityProfile: profile, modality: profile.modalities[0]! };
};
const inputModes: readonly JourneyInputMode[] = [{ id: "mode", selectInputModality: (operation) => decide(operation) }];

/** Scripted device behaviour for one run. */
type Script = Readonly<{ missing?: boolean; tapError?: Error; entry?: "deep-link" }>;
const isPrompt = (query: string) => query.includes("permission_allow_button") || query.includes("XCUIElementTypeAlert");

/** A fake device session for both platforms that records every command it receives. */
function recorder(script: Script = {}) {
  const calls: string[] = [];
  const events: unknown[] = [];
  let prompted = false;
  const session = {
    id: "session",
    async findElements(query: string) {
      calls.push(`find ${query}`);
      if (isPrompt(query)) {
        if (prompted) return [];
        prompted = true;
        return [{ elementId: "prompt" }];
      }
      return script.missing ? [] : [{ elementId: "target" }, { elementId: "target" }];
    },
    async tap(id: string) { calls.push(`tap ${id}`); if (id === "target" && script.tapError) throw script.tapError; },
    async swipeDown(id: string) { calls.push(`swipe-down ${id}`); },
    async setValue(id: string, value: string) { calls.push(`type ${id} ${value}`); },
    async source() { calls.push("source"); return "<hierarchy/>"; },
    async screenshot() { calls.push("screenshot"); return ""; },
    async deviceMetrics() { calls.push("metrics"); return {}; },
    async activateApplication(id: string) { calls.push(`activate ${id}`); },
    async terminateApplication(id: string, timeoutMs?: number) { calls.push(`terminate ${id} ${timeoutMs ?? ""}`.trim()); },
    async clearApplication(id: string) { calls.push(`clear ${id}`); },
    async openDeepLink(url: string, id: string) { calls.push(`deep-link ${url} ${id}`); },
    async close() { calls.push("close"); }
  };
  const observer = {
    name: "recorder",
    onExecutionStarted({ execution }: { readonly execution: { runId: string; executionId: string; inputMode: { id: string } } }) {
      events.push({ hook: "onExecutionStarted", runId: execution.runId, executionId: execution.executionId, inputModeId: execution.inputMode.id });
    },
    onAction(action: unknown) { events.push({ hook: "onAction", action }); },
    async observeOperation(observation: AppiumOperationObservation | IosAppiumOperationObservation) {
      const entry: Record<string, unknown> = { hook: "observeOperation", stage: observation.stage, operation: observation.operation.id };
      if ("session" in observation) {
        Object.assign(entry, {
          targets: observation.targets.map((target) => target.elementId), expectedMatchCount: observation.expectedMatchCount,
          ...(observation.decision ? { modality: observation.decision.modality.id, materialization: observation.decision.materialization?.id } : {}),
          source: await observation.session.source()
        });
        try { await observation.session.tap("target"); } catch (error) { entry.mutation = (error as Error).message; }
      }
      events.push(entry);
    }
  };
  const sessionFactory = async (input: AppiumSessionOptions) => { calls.push(`open ${JSON.stringify(input)}`); return session; };
  const client = Object.freeze({
    name: "client",
    resolveEntry: () => script.entry === "deep-link" ? Object.freeze({ kind: "deep-link" as const, url: "app://open" }) : Object.freeze({ kind: "application" as const }),
    resolveTransitionValue: () => "alice"
  });
  return { calls, events, session, observer, sessionFactory, client };
}
type Recorder = ReturnType<typeof recorder>;

const udids: Readonly<Record<Platform, string>> = { android: "device-1", ios: "sim-1" };

function executorFor(platform: Platform, recording: Recorder, devices: Readonly<Record<string, { udid: string }>> = { touchpoint: { udid: udids[platform] } }): JourneyExecutor {
  const common = {
    client: recording.client, devices, assertionTimeoutMs: 0, executionObservers: [recording.observer], sessionFactory: recording.sessionFactory,
    connection: { hostname: "127.0.0.1", port: 4799, path: "/" },
    prepare: async () => { recording.calls.push("prepare"); },
    verifyInstallation: async ({ udid }: { udid: string }) => { recording.calls.push(`verify ${udid}`); }
  };
  return platform === "android"
    ? appiumExecutor({ ...common, application: { apk: "/application.apk", package: "test.application", activity: "test.Activity" }, preserveApkSignature: true })
    : appiumIosExecutor({ ...common, application: { app: "/Test.app", bundleId: "test.bundle" } });
}

const message = (error: unknown) => error instanceof Error ? { name: error.name, message: error.message } : { name: "Error", message: String(error) };

async function run(platform: Platform, plan: JourneyPlan, script: Script = {}) {
  const recording = recorder(script);
  const result = await runJourney({ runId: "run", plan, inputModes, executor: executorFor(platform, recording), observerTimeoutMs: 1_000 });
  return {
    ok: result.ok,
    outcomes: result.executions.map((execution) => [execution.executionId, execution.outcome.kind]),
    errors: result.errors.map(({ name, message }) => ({ name, message })),
    observerErrors: (result.observerErrors ?? []).map((error) => error.message),
    disposition: result.resourceDisposition.kind,
    calls: recording.calls,
    events: recording.events
  };
}

/** Each operation the executor is asked to describe, and the refusal if it has one. */
function describe(platform: Platform, operations: Readonly<Record<string, JourneyPlanOperation>>) {
  const executor = executorFor(platform, recorder());
  return Object.fromEntries(Object.entries(operations).map(([name, operation]) => {
    try { executor.describeOperation!(operation); return [name, "accepted"]; }
    catch (error) { return [name, message(error).message]; }
  }));
}

async function sessionRules(platform: Platform) {
  const recording = recorder();
  const outcomes: string[] = [];
  const refused = async (work: () => unknown) => { try { await work(); } catch (error) { outcomes.push(message(error).message); } };
  await withResourceScope({}, async (resources) => {
    const execution = executorFor(platform, recording).createSession({ resources, context: { runId: "run", executionId: "rules", inputMode: { id: "mode" }, plan: { id: "plan", operations: [state] } } });
    await refused(() => execution.openEntry(state));
    await execution.start();
    await Promise.all([execution.openEntry(state), execution.openEntry(state)]);
    await refused(() => execution.openEntry({ ...state, actorId: "another-actor" }));
    await refused(() => execution.openEntry({ ...state, touchpointId: "unknown" }));
  });
  return { outcomes, opened: recording.calls.filter((call) => call.startsWith("open ")).length, closed: recording.calls.filter((call) => call === "close").length };
}

const androidApplication = { apk: "/a.apk", package: "p", activity: "a" };
const iosApplication = { app: "/A.app", bundleId: "b" };

function construction(platform: Platform) {
  const { client } = recorder();
  const attempt = (devices: Readonly<Record<string, { udid: string }>>, android = androidApplication, ios = iosApplication) => {
    try {
      if (platform === "android") appiumExecutor({ client, devices, application: android });
      else appiumIosExecutor({ client, devices, application: ios });
      return "accepted";
    } catch (error) { return message(error).message; }
  };
  const valid = { touchpoint: { udid: "u" } };
  return {
    noDevices: attempt({}), noUdid: attempt({ touchpoint: { udid: "" } }), sharedDevice: attempt({ a: { udid: "same" }, b: { udid: "same" } }),
    missingIdentity: attempt(valid, { ...androidApplication, package: "" }, { ...iosApplication, bundleId: "" }),
    missingArtifact: attempt(valid, { ...androidApplication, apk: "" }, { ...iosApplication, app: "" })
  };
}

/** Everything the executor sends to a device and to its observers, for the platform's scripted runs. */
export async function characterizeExecutor(platform: Platform) {
  const journey: JourneyPlan = { id: "journey", operations: [state, typed, tapped, passThrough, flow] };
  return {
    journey: await run(platform, journey),
    deepLink: await run(platform, { id: "deep-link", operations: [state] }, { entry: "deep-link" }),
    failedTap: await run(platform, { id: "failed-tap", operations: [tapped] }, { tapError: Object.assign(new Error("Modeled target is stale"), { name: "stale element reference" }) }),
    locatorTimeout: await run(platform, { id: "locator-timeout", operations: [state] }, { missing: true }),
    touchMaterialization: await run(platform, { id: "touch", operations: [state, refreshed] }),
    describe: describe(platform, {
      state, typed, tapped, passThrough, flow, refreshed,
      unknownTouchpoint: { ...state, touchpointId: "unknown" },
      negativeCount: { ...state, target: { ...state.target, expectedMatchCount: -1 } },
      touchOnly: transition("touch-only", 1, [touch]),
      tapMaterialization: { ...typed, materializations: [{ id: "urn:material:tap", transitionId: "typed", modality: { id: touchTapInputModalityId }, steps: [{ id: "urn:step:tap", kind: "activation" as const }] }] },
      startLocator: { ...refreshed, materializations: [{ ...refresh, startLocator: locator }] },
      shortcutStep: { ...refreshed, materializations: [{ ...refresh, steps: [{ id: "urn:step:shortcut", kind: "shortcut" as const }] }] },
      unsupportedMove: { ...refreshed, materializations: [{ ...refresh, steps: [{ id: "urn:step:next", kind: "move" as const, moveKind: { id: "operability:nextPage", type: "move" as const } }] }] }
    }),
    session: await sessionRules(platform),
    construction: construction(platform)
  };
}
