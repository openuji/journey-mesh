import assert from "node:assert/strict";
import test from "node:test";
import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import { appiumCommandForModality } from "../src/index.js";
import {
  appiumIosExecutor,
  appiumIosExecutorName,
  appiumIosLocatorQuery,
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  validateAppiumIosOperation
} from "../src/ios.js";
import { runJourney, type TransitionPlanOperation } from "@journey-mesh/runner";
import { inputModalityProfile, locator, NativeSession, plan, state, transition } from "./native-harness.js";

const client = Object.freeze({
  name: "pure-ios-client",
  resolveEntry: () => Object.freeze({ kind: "application" as const }),
  resolveTransitionValue: () => "http://127.0.0.1:18086"
});
const options = (session: NativeSession) => ({
  client,
  application: { app: "/Nextcloud.app", bundleId: "it.twsweb.Nextcloud" },
  devices: { touchpoint: { udid: "sim-1" } },
  sessionFactory: async () => session,
  assertionTimeoutMs: 0
});

test("iOS XCUITest query compilation maps roles, name, label, and visibility deterministically", () => {
  const before = structuredClone(locator);
  const query = appiumIosLocatorQuery(locator);
  assert.equal(query, appiumIosLocatorQuery(locator));
  assert.deepEqual(locator, before);
  assert.match(query, /XCUIElementTypeTextField/);
  assert.match(query, /XCUIElementTypeSecureTextField/);
  assert.match(query, /@visible='true'/);
  assert.equal(
    appiumIosLocatorQuery({
      id: "login-button",
      role: "button",
      features: [{ id: "login-id", name: "name", value: "login" }],
      contexts: []
    }),
    "//*[(@type='XCUIElementTypeButton') and @name='login' and @visible='true']"
  );
  assert.equal(
    appiumIosLocatorQuery({
      id: "file-row",
      role: "row",
      features: [{ id: "file-label", name: "label", value: "report.pdf" }],
      contexts: []
    }),
    "//*[(@type='XCUIElementTypeCell') and @label='report.pdf' and @visible='true']"
  );
  assert.equal(
    appiumIosLocatorQuery({
      id: "files-collection",
      role: "list",
      features: [{ id: "collection-name", name: "name", value: "NCCollectionViewCommon" }],
      contexts: []
    }, { requireVisible: false }),
    "//*[(@type='XCUIElementTypeCollectionView' or @type='XCUIElementTypeTable') and @name='NCCollectionViewCommon']"
  );
  assert.equal(appiumCommandForModality(touchTapInputModalityId), "tap");
  assert.equal(appiumCommandForModality(keyboardTextEntryInputModalityId), "type");
});

test("Appium iOS owns fresh installation, deterministic application and deep-link entry, and text input", async () => {
  const session = new NativeSession();
  let capabilities: Readonly<Record<string, unknown>> | undefined;
  const executor = appiumIosExecutor({
    ...options(session),
    sessionFactory: async (input) => {
      capabilities = input.capabilities;
      return session;
    }
  });
  assert.equal(executor.name, appiumIosExecutorName);
  const result = await runJourney({
    plan,
    inputModes: [
      {
        id: "inputMode",
        selectInputModality: () => ({
          inputModeId: "inputMode",
          inputModalityProfile,
          modality: inputModalityProfile.modalities[0]!
        })
      }
    ],
    executor
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(capabilities?.["appium:fullReset"], true);
  assert.equal(capabilities?.["appium:noReset"], false);
  assert.equal(capabilities?.["appium:udid"], "sim-1");
  assert.equal(capabilities?.["appium:app"], "/Nextcloud.app");
  assert.equal(capabilities?.["appium:bundleId"], "it.twsweb.Nextcloud");
  assert.equal(capabilities?.["appium:autoAcceptAlerts"], undefined);
  assert.equal(capabilities?.["appium:settings[respectSystemAlerts]"], true);
  assert.deepEqual(session.calls, [
    "activate:it.twsweb.Nextcloud",
    "find",
    "find",
    "type:http://127.0.0.1:18086",
    "close"
  ]);

  const deepLinkSession = new NativeSession();
  const deepLinkResult = await runJourney({
    plan: { id: "deep-link-plan", operations: [state] },
    inputModes: [{ id: "inputMode" }],
    executor: appiumIosExecutor({
      ...options(deepLinkSession),
      client: Object.freeze({
        name: "deep-link-client",
        resolveEntry: () => Object.freeze({ kind: "deep-link" as const, url: "nextcloud://open-file" }),
        resolveTransitionValue: () => undefined
      })
    })
  });
  assert.equal(deepLinkResult.ok, true, JSON.stringify(deepLinkResult.errors));
  assert.equal(deepLinkSession.calls[0], "deep-link:it.twsweb.Nextcloud:nextcloud://open-file");
});

test("iOS state validation compiles the observation query and refuses an invalid match count", () => {
  validateAppiumIosOperation(state);
  assert.throws(() => validateAppiumIosOperation({ ...state, target: { ...state.target, expectedMatchCount: -1 } }), /Invalid native match count -1/);
});

test("an executor without its app bundle or its bundleId is refused when constructed", () => {
  assert.throws(() => appiumIosExecutor({ ...options(new NativeSession()), application: { app: "", bundleId: "it.twsweb.Nextcloud" } }), /requires an app bundle path/);
  assert.throws(() => appiumIosExecutor({ ...options(new NativeSession()), application: { app: "/Nextcloud.app", bundleId: "" } }), /requires bundleId/);
});

test("iOS validates touch and touch-tap materializations while refusing unsupported moves, shortcuts and text-entry materializations", async () => {
  const touchTapMaterialization = {
    id: "urn:material:touch-tap",
    transitionId: "username",
    modality: { id: touchTapInputModalityId },
    steps: [{ id: "urn:step:tap", kind: "activation" as const }]
  };
  const executor = appiumIosExecutor(options(new NativeSession()));
  const withMaterials = (materializations: readonly import("@journey-mesh/execution-model").ResolvedTransitionMaterialization[]): TransitionPlanOperation => ({
    ...transition,
    interaction: { kind: "input", requiredInputModalityProfiles: [inputModalityProfile], materializations }
  });
  assert.doesNotThrow(() => executor.describeOperation!(withMaterials([touchTapMaterialization])));
  assert.throws(
    () => executor.describeOperation!(withMaterials([{ ...touchTapMaterialization, steps: [{ id: "urn:step:move", kind: "move", moveKind: { id: swipeDownMoveKindId, type: "move" } }] }])),
    /Appium iOS does not support urn:openuji:move:swipe-down through urn:openuji:input:touch-tap/
  );
  assert.throws(
    () => executor.describeOperation!(withMaterials([{ ...touchTapMaterialization, modality: { id: keyboardTextEntryInputModalityId } }])),
    /Appium iOS does not perform TransitionMaterialization urn:material:touch-tap \(urn:openuji:input-modality:keyboard-text-entry\)/
  );
  assert.doesNotThrow(() =>
    executor.describeOperation!(withMaterials([{ ...touchTapMaterialization, modality: { id: "observability:keyboard" } }]))
  );

  const touchModality = { id: touchInputModalityId, label: "Touch" };
  const touchInputModalityProfile = { id: "urn:input-modality-profile:touch", modalities: [touchModality] };
  assert.throws(
    () => executor.describeOperation!({
      ...transition,
      interaction: { kind: "input", requiredInputModalityProfiles: [touchInputModalityProfile], materializations: [] }
    }),
    /urn:openuji:input:touch requires a TransitionMaterialization/
  );
  assert.doesNotThrow(
    () => executor.describeOperation!(withMaterials([{ id: "urn:material:start", transitionId: "username", modality: touchModality, startLocator: locator, steps: [{ id: "urn:step:1", kind: "activation" }] }]))
  );
  assert.throws(
    () => executor.describeOperation!(withMaterials([{ id: "urn:material:shortcut", transitionId: "username", modality: touchModality, steps: [{ id: "urn:step:1", kind: "shortcut" }] }])),
    /does not perform ShortcutSteps/
  );
  assert.throws(
    () => executor.describeOperation!(withMaterials([{ id: "urn:material:move", transitionId: "username", modality: touchModality, steps: [{ id: "urn:step:1", kind: "move", moveKind: { id: "operability:nextPage", type: "move" } }] }])),
    /does not support operability:nextPage through urn:openuji:input:touch/
  );

  const touchMaterialization = {
    id: "urn:material:refresh:touch",
    transitionId: "username",
    modality: touchModality,
    steps: [
      { id: "urn:step:refresh:1", kind: "move" as const, moveKind: { id: swipeDownMoveKindId, type: "move" as const }, locator },
      { id: "urn:step:refresh:2", kind: "activation" as const, locator }
    ]
  };
  const touchOperation: TransitionPlanOperation = {
    ...transition,
    interaction: { kind: "input", requiredInputModalityProfiles: [touchInputModalityProfile], materializations: [touchMaterialization] }
  };
  assert.doesNotThrow(() => executor.describeOperation!(touchOperation));

  const touchSession = new NativeSession();
  const recordedActions: Array<{ command: string; gesture?: string; stepId?: string; status: string }> = [];
  const touchResult = await runJourney({
    plan: { id: "touch-plan", operations: [state, touchOperation] },
    inputModes: [{
      id: "touch",
      selectInputModality: () => ({
        inputModeId: "touch",
        inputModalityProfile: touchInputModalityProfile,
        modality: touchModality,
        materialization: touchMaterialization
      })
    }],
    executor: appiumIosExecutor({
      ...options(touchSession),
      executionObservers: [{
        name: "actions",
        onAction: (event) => {
          recordedActions.push({ command: event.command, gesture: event.gesture, stepId: event.stepId, status: event.status });
        }
      }]
    })
  });
  assert.equal(touchResult.ok, true, JSON.stringify(touchResult.errors));
  assert.deepEqual(touchSession.calls.filter((call) => call.startsWith("swipe-down") || call === "tap"), ["swipe-down:target", "tap"]);
  assert.deepEqual(recordedActions, [
    { command: "move", gesture: undefined, stepId: "urn:step:refresh:1", status: "attempted" },
    { command: "move", gesture: "swipe-down", stepId: "urn:step:refresh:1", status: "completed" },
    { command: "activate", gesture: undefined, stepId: "urn:step:refresh:2", status: "attempted" },
    { command: "activate", gesture: "tap", stepId: "urn:step:refresh:2", status: "completed" }
  ]);

  const session = new NativeSession();
  // Declared through the selected modality, so the runner passes it on and the executor is the one that refuses it.
  const declared = { ...touchTapMaterialization, modality: inputModalityProfile.modalities[0]! };
  const result = await runJourney({
    plan: { id: "plan", operations: [state, withMaterials([declared])] },
    inputModes: [
      {
        id: "selected",
        selectInputModality: () => ({
          inputModeId: "selected",
          inputModalityProfile,
          modality: inputModalityProfile.modalities[0]!,
          materialization: declared
        })
      }
    ],
    executor: appiumIosExecutor(options(session))
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /Appium iOS does not perform TransitionMaterialization urn:material:touch-tap \(.+\)/);
  assert.equal(session.calls.some((call) => call.startsWith("type:")), false, session.calls.join(","));
});
