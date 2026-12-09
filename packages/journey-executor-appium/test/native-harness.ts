import { keyboardTextEntryInputModalityId } from "@openuji/journey-execution-model";
import type { ActivationBackedTransitionPlanOperation, JourneyExecutionDescriptor, JourneyExecutor, JourneyInputMode, JourneyPlan, StatePlanOperation } from "@openuji/journey-runner";
import { appiumExecutor, type AppiumDeviceConfig, type AppiumExecutionObserverOf, type AppiumSession, type NativeAppiumSession } from "../src/index.js";
import { appiumIosExecutor, type IosAppiumSession } from "../src/ios.js";

export const locator = { id: "field", role: "textbox", accessibleName: "Account", features: [], contexts: [] };
export const binding = { id: "binding", surfaceId: "surface", eventId: "event", requiredInputModalityProfiles: [], locators: [locator] };
export const vertex = { id: "state", type: "State" as const };
const base = {
  actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: "state" }, entryBinding: { id: "entry-binding", value: "application" }
};
export const state: StatePlanOperation = {
  ...base, id: "state-operation", sequence: 0, kind: "state", state: vertex, surface: { id: "surface" },
  target: { expectedMatchCount: 1, bindings: [binding], observation: { stateId: "state", surfaceId: "surface", expectedMatchCount: 1, bindings: [binding] } }
};
export const inputModalityProfile = { id: "text-entry", modalities: [{ id: keyboardTextEntryInputModalityId }] };
export const transition: ActivationBackedTransitionPlanOperation = {
  ...base, id: "transition-operation", sequence: 1, kind: "transition",
  transition: { id: "username", from: "state", to: "state" }, from: vertex, to: vertex, surface: { id: "surface" },
  activation: { transitionId: "username", eventId: "event", from: vertex, to: vertex, surfaceId: "surface", requiredInputModalityProfiles: [inputModalityProfile], bindings: [binding] },
  effects: []
};
export const plan: JourneyPlan = { id: "plan", operations: [state, transition] };
/** An input mode that performs transitions through `profile`, text entry unless another is given. */
export const selecting = (id: string, profile: ActivationBackedTransitionPlanOperation["activation"]["requiredInputModalityProfiles"][number] = inputModalityProfile): JourneyInputMode =>
  ({ id, selectInputModality: () => ({ inputModeId: id, inputModalityProfile: profile, modality: profile.modalities[0]! }) });

export const client = Object.freeze({
  name: "pure-client",
  resolveEntry: () => Object.freeze({ kind: "application" as const }),
  resolveTransitionValue: () => "alice"
});

/** A device session for either platform that records each command; no platform prompt shows unless a test adds one. */
export class NativeSession implements AppiumSession, IosAppiumSession {
  readonly id = "session";
  readonly calls: string[] = [];
  closeError?: Error;
  async findElements(_query: string) { this.calls.push("find"); return [{ elementId: "target" }]; }
  async tap(_id: string) { this.calls.push("tap"); }
  async swipeDown(id: string) { this.calls.push(`swipe-down:${id}`); }
  async setValue(_id: string, value: string) { this.calls.push(`type:${value}`); }
  async source() { this.calls.push("source"); return "<hierarchy/>"; }
  async screenshot() { this.calls.push("screenshot"); return ""; }
  async deviceMetrics() { return {}; }
  async activateApplication(id: string) { this.calls.push(`activate:${id}`); }
  async terminateApplication(id: string, _timeoutMs?: number) { this.calls.push(`terminate:${id}`); }
  async clearApplication(id: string) { this.calls.push(`clear:${id}`); }
  async openDeepLink(url: string, id: string) { this.calls.push(`deep-link:${id}:${url}`); }
  async close() { this.calls.push("close"); if (this.closeError) throw this.closeError; }
}

/** The executor options every platform takes the same way. */
export type HarnessOptions = Readonly<{
  devices?: Readonly<Record<string, AppiumDeviceConfig>>;
  sessionFactory?: () => Promise<NativeSession>;
  executionObservers?: readonly AppiumExecutionObserverOf<NativeAppiumSession<unknown>>[];
  prepare?: (signal?: AbortSignal) => Promise<void>;
  verifyInstallation?: (input: { udid: string; execution: JourneyExecutionDescriptor; signal?: AbortSignal }) => Promise<void>;
}>;

export type NativePlatform = Readonly<{
  /** How the executor names itself in errors. */
  label: string;
  udid: string;
  applicationId: string;
  /** Identifies an unmodeled platform prompt in the read-only polling test. */
  prompt: string;
  executor(session: NativeSession, options?: HarnessOptions): JourneyExecutor;
}>;

const common = (session: NativeSession, udid: string) => ({ client, devices: { touchpoint: { udid } }, sessionFactory: async () => session, assertionTimeoutMs: 0 });

export const nativePlatforms: readonly NativePlatform[] = [
  {
    label: "Appium", udid: "device-1", prompt: "permission_allow_button", applicationId: "test.application",
    executor: (session, options = {}) => appiumExecutor({
      ...common(session, "device-1"), application: { apk: "/application.apk", package: "test.application", activity: "test.Activity" }, ...options
    })
  },
  {
    label: "Appium iOS", udid: "sim-1", prompt: "XCUIElementTypeAlert", applicationId: "test.bundle",
    executor: (session, options = {}) => appiumIosExecutor({ ...common(session, "sim-1"), application: { app: "/Test.app", bundleId: "test.bundle" }, ...options })
  }
];
