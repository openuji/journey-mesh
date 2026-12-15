// Pure native recognition, interaction policy derivation, Appium materialisation provider, prepared execution,
// canonical failure and conservative native continuation safety — all independently runnable without a native device.
import assert from "node:assert/strict";
import test from "node:test";
import {
  keyboardInputModalityId, keyboardTextEntryInputModalityId, swipeDownMoveKindId, touchInputModalityId,
  type ResolvedAccessibleLocator, type ResolvedTransitionMaterialization, type TransitionPlanOperation
} from "@journey-mesh/execution-model";
import { MaterialisationError, type RequiredMovement } from "@journey-mesh/plugin";
import { runJourney, withJourneySession, type JourneyPlan } from "@journey-mesh/runner";
import {
  androidVocabulary, appiumExecutor, appiumMaterialisingExecutor, matchNativeLocator, matchNativeObservation,
  parseNativeScreen, synthesizeNativeLocator, touchNavigationPolicy, touchTapInputModalityId, type NativeInteractionPolicy
} from "../src/index.js";
import { appiumIosExecutor, appiumIosMaterialisingExecutor, iosVocabulary } from "../src/ios.js";
import { appiumAndroidExecutorPlugin } from "../src/plugin.js";
import { appiumIosExecutorPlugin } from "../src/ios-plugin.js";
import { NativeSession, state } from "./native-harness.js";

const androidXml = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <android.widget.FrameLayout class="android.widget.FrameLayout" displayed="true">
    <android.widget.EditText class="android.widget.EditText" resource-id="com.nextcloud.client:id/password" text="top-secret" password="true" displayed="true" enabled="true" clickable="true"/>
    <android.widget.LinearLayout class="android.view.ViewGroup" resource-id="com.nextcloud.client:id/notification_buttons" displayed="true">
      <android.widget.Button class="android.widget.Button" resource-id="com.nextcloud.client:id/accept_button" text="Accept" displayed="true" enabled="true" clickable="true"/>
    </android.widget.LinearLayout>
    <android.widget.Button class="android.widget.Button" text="Duplicate" displayed="true" clickable="true"/>
    <android.widget.Button class="android.widget.Button" text="Duplicate" displayed="true" clickable="true"/>
  </android.widget.FrameLayout>
</hierarchy>`;

const iosFilesXml = `<?xml version="1.0" encoding="UTF-8"?>
<AppiumAUT>
  <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true">
    <XCUIElementTypeCollectionView type="XCUIElementTypeCollectionView" name="NCCollectionViewCommon" visible="false" enabled="true" hittable="false"/>
    <XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" name="password" label="Password" value="secret-val" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeTabBar type="XCUIElementTypeTabBar" name="Tab Bar" visible="true">
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Files" name="Files" visible="true" enabled="true" hittable="true"/>
    </XCUIElementTypeTabBar>
    <XCUIElementTypeButton type="XCUIElementTypeButton" label="Notifications" name="notifications" visible="true" enabled="true" hittable="true"/>
  </XCUIElementTypeApplication>
</AppiumAUT>`;

const iosFilesTabLocator: ResolvedAccessibleLocator = {
  id: "urn:locator:ios-files-tab", role: "button", accessibleName: "Files", features: [],
  contexts: [{ id: "urn:locator:ios-tab-bar", role: "navigation", features: [{ id: "f1", name: "name", value: "Tab Bar" }], contexts: [] }]
};
const androidAcceptLocator: ResolvedAccessibleLocator = {
  id: "urn:locator:android-accept", role: "button", accessibleName: "Accept", features: [{ id: "f-id", name: "resource-id", value: "com.nextcloud.client:id/accept_button" }],
  contexts: [{ id: "urn:locator:buttons", role: "android.view.ViewGroup", features: [{ id: "f-ctx", name: "resource-id", value: "com.nextcloud.client:id/notification_buttons" }], contexts: [] }]
};

function movementOf(id: string, locators: readonly ResolvedAccessibleLocator[], modalityIds: readonly string[], label = id): RequiredMovement {
  const profiles = modalityIds.map((modality, i) => ({ id: `p:${i}`, modalities: [{ id: modality }] }));
  return {
    kind: "required-movement",
    sourceStates: ["urn:state:from"],
    operation: {
      id: `op:${id}`, sequence: 1, kind: "transition", actorId: "bob", touchpointId: "touchpoint",
      entry: { id: "entry", stateId: "urn:state:from" },
      transition: { id, label, from: "urn:state:from", to: "urn:state:to" },
      from: { id: "urn:state:from", type: "State" }, to: { id: "urn:state:to", type: "State" },
      effects: [],
      interaction: { kind: "input", requiredInputModalityProfiles: profiles, materializations: [] },
      ...(locators.length ? {
        observation: {
          surface: { id: "urn:surface:cmd" }, event: { id: "urn:event:act" },
          bindings: [{ id: "urn:obs:cmd", surfaceId: "urn:surface:cmd", eventId: "urn:event:act", requiredInputModalityProfiles: profiles, locators }]
        }
      } : {})
    }
  };
}

test("native XML recognition matches locators with ancestor contexts, synthesizes unique locators and redacts password fields", () => {
  const android = parseNativeScreen(androidXml, androidVocabulary, "android");
  const password = android.nodes.find((node) => node.attributes["resource-id"] === "com.nextcloud.client:id/password")!;
  assert.equal(password.attributes.text, "", "Android password text is redacted");
  const accept = matchNativeLocator(android, androidVocabulary, androidAcceptLocator);
  assert.equal(accept.length, 1);
  assert.deepEqual(synthesizeNativeLocator(android, androidVocabulary, accept[0]!), { role: "button", features: { "resource-id": "com.nextcloud.client:id/accept_button" } });
  const dup = android.nodes.find((node) => node.name === "Duplicate")!;
  assert.equal(synthesizeNativeLocator(android, androidVocabulary, dup), undefined, "ambiguous nodes never synthesize a locator");

  const ios = parseNativeScreen(iosFilesXml, iosVocabulary, "ios");
  const secure = ios.nodes.find((node) => node.nativeType === "XCUIElementTypeSecureTextField")!;
  assert.equal(secure.attributes.value, "", "iOS secure text value is redacted");
  assert.equal(matchNativeObservation(ios, iosVocabulary, [{ id: "b", surfaceId: "s", eventId: "e", requiredInputModalityProfiles: [], locators: [iosFilesTabLocator] }]).length, 1);
});

test("touch-navigation derives native activations, iOS pull-to-refresh on a list while observing a tab, text entry no-steps, and reports unused options", () => {
  const ios = parseNativeScreen(iosFilesXml, iosVocabulary, "ios");
  const options = touchNavigationPolicy.parseOptions({
    gestures: {
      "urn:transition:bob-refreshes-files": { moveKind: swipeDownMoveKindId, target: { role: "list", features: { name: "NCCollectionViewCommon" } } },
      "urn:transition:never-seen": { moveKind: swipeDownMoveKindId, target: { role: "list", features: { name: "Other" } } }
    }
  });
  const used = new Set<string>();
  const refresh = touchNavigationPolicy.derive({
    platform: "ios", vocabulary: iosVocabulary, screen: ios,
    movement: movementOf("urn:transition:bob-refreshes-files", [iosFilesTabLocator], [touchInputModalityId], "Refresh files"),
    modalities: { canonical: touchInputModalityId, fallbacks: [touchTapInputModalityId] },
    supportedModalities: [touchInputModalityId, touchTapInputModalityId, keyboardTextEntryInputModalityId],
    supportedMoveKinds: [swipeDownMoveKindId]
  }, options, used);
  assert.equal(refresh.kind, "ways");
  assert.deepEqual(refresh.ways.canonical.steps, [{ kind: "move", moveKindId: swipeDownMoveKindId, locator: { role: "list", features: { name: "NCCollectionViewCommon" } } }]);
  assert.equal(refresh.ways.fallbacks.length, 1, "permitted cross-modality fallback targets observed Command with start locator");
  assert.deepEqual(refresh.ways.fallbacks[0]!.start, { declared: "urn:locator:ios-files-tab" });
  assert.deepEqual(touchNavigationPolicy.unusedOptions!(options, used), ["touch-navigation gesture override for urn:transition:never-seen matched no movement"]);

  const android = parseNativeScreen(androidXml, androidVocabulary, "android");
  const tap = touchNavigationPolicy.derive({
    platform: "android", vocabulary: androidVocabulary, screen: android,
    movement: movementOf("urn:transition:accept", [androidAcceptLocator], [touchTapInputModalityId], "Accept"),
    modalities: { canonical: touchTapInputModalityId, fallbacks: [] },
    supportedModalities: [touchTapInputModalityId, touchInputModalityId, keyboardTextEntryInputModalityId],
    supportedMoveKinds: []
  }, touchNavigationPolicy.parseOptions({}), new Set());
  assert.equal(tap.kind, "ways");
  assert.deepEqual(tap.ways.canonical.steps, [{ kind: "activation", locator: { declared: "urn:locator:android-accept" } }]);

  const textEntry = touchNavigationPolicy.derive({
    platform: "android", vocabulary: androidVocabulary, screen: android,
    movement: movementOf("urn:transition:password", [{ id: "urn:loc:pw", role: "textbox", features: [{ id: "f", name: "resource-id", value: "com.nextcloud.client:id/password" }], contexts: [] }], [keyboardTextEntryInputModalityId]),
    modalities: { canonical: keyboardTextEntryInputModalityId, fallbacks: [] },
    supportedModalities: [touchTapInputModalityId, touchInputModalityId, keyboardTextEntryInputModalityId],
    supportedMoveKinds: []
  }, touchNavigationPolicy.parseOptions({}), new Set());
  assert.equal(textEntry.kind, "no-steps");
});

test("touch-navigation rejects unsupported modalities, unsupported move kinds, missing/ambiguous targets and unknown intent", () => {
  const android = parseNativeScreen(androidXml, androidVocabulary, "android");
  const baseInput = {
    platform: "android" as const, vocabulary: androidVocabulary, screen: android,
    supportedModalities: [touchTapInputModalityId, touchInputModalityId, keyboardTextEntryInputModalityId],
    supportedMoveKinds: [] as readonly string[]
  };
  const empty = touchNavigationPolicy.parseOptions({});

  const expectFailure = (kind: MaterialisationError["failure"]["kind"], fn: () => unknown) =>
    assert.throws(fn, (err: unknown) => err instanceof MaterialisationError && err.failure.kind === kind);

  expectFailure("unsupported-interaction", () => touchNavigationPolicy.derive({
    ...baseInput, movement: movementOf("t", [androidAcceptLocator], [keyboardInputModalityId]),
    modalities: { canonical: keyboardInputModalityId, fallbacks: [] }
  }, empty, new Set()));

  expectFailure("unsupported-interaction", () => touchNavigationPolicy.derive({
    ...baseInput, movement: movementOf("urn:t:swipe", [androidAcceptLocator], [touchInputModalityId]),
    modalities: { canonical: touchInputModalityId, fallbacks: [] }
  }, touchNavigationPolicy.parseOptions({ gestures: { "urn:t:swipe": { moveKind: swipeDownMoveKindId, target: { role: "button", accessibleName: "Accept" } } } }), new Set()));

  expectFailure("unknown-intent", () => touchNavigationPolicy.derive({
    ...baseInput, movement: movementOf("t", [], [touchTapInputModalityId]),
    modalities: { canonical: touchTapInputModalityId, fallbacks: [] }
  }, empty, new Set()));

  expectFailure("recognition", () => touchNavigationPolicy.derive({
    ...baseInput, movement: movementOf("t", [{ id: "missing", role: "button", accessibleName: "Absent", features: [], contexts: [] }], [touchTapInputModalityId]),
    modalities: { canonical: touchTapInputModalityId, fallbacks: [] }
  }, empty, new Set()));

  expectFailure("unresolved-structure", () => touchNavigationPolicy.derive({
    ...baseInput, movement: movementOf("t", [{ id: "dup", role: "button", accessibleName: "Duplicate", features: [], contexts: [] }], [touchTapInputModalityId]),
    modalities: { canonical: touchTapInputModalityId, fallbacks: [] }
  }, empty, new Set()));
});

test("Appium provider derives from live session XML and plugins support custom application-specific policies", async () => {
  const session = new NativeSession();
  session.source = async () => iosFilesXml;
  const client = Object.freeze({ name: "ios", resolveEntry: () => ({ kind: "application" as const }), resolveTransitionValue: () => undefined });
  const policy = { policy: touchNavigationPolicy, options: touchNavigationPolicy.parseOptions({ gestures: { "urn:transition:bob-refreshes-files": { moveKind: swipeDownMoveKindId, target: { role: "list", features: { name: "NCCollectionViewCommon" } } } } }) };
  const { executor, provider } = appiumIosMaterialisingExecutor({
    client, application: { app: "/Nextcloud.app", bundleId: "it.twsweb.Nextcloud" },
    devices: { touchpoint: { udid: "sim-1" } }, sessionFactory: async () => session, assertionTimeoutMs: 0
  }, policy);
  const movement = movementOf("urn:transition:bob-refreshes-files", [iosFilesTabLocator], [touchInputModalityId], "Refresh files");
  assert.deepEqual(provider.modalitiesFor(movement), [touchInputModalityId, touchTapInputModalityId, keyboardTextEntryInputModalityId]);
  await withJourneySession({ executor, context: { runId: "r", executionId: "e", inputMode: { id: "touch" } } }, async (live) => {
    await live.open(movement.operation);
    const derived = await provider.derive(movement, { canonical: touchInputModalityId, fallbacks: [] });
    assert.equal(derived.ways?.canonical.steps[0]?.kind, "move");
    assert.deepEqual(await provider.search(movement, touchInputModalityId), { none: "Appium iOS does not explore alternative native paths through urn:openuji:input:touch" });
    return { outcome: { kind: "passed" as const } };
  });

  // Custom policy registration via both Android and iOS plugin factories.
  const custom: NativeInteractionPolicy<Readonly<{ tag: string }>> = {
    name: "custom-app", version: "2",
    parseOptions: (raw) => ({ tag: String((raw as { tag?: string })?.tag ?? "default") }),
    derive: () => ({ kind: "no-steps", expectedStart: "custom", actualPosition: "custom" })
  };
  const androidPlugin = appiumAndroidExecutorPlugin({ "custom-app": custom });
  const iosPlugin = appiumIosExecutorPlugin({ "custom-app": custom });
  const ctx = { configPath: "/mesh.yaml", env: {}, testId: "t", operations: [], resolvePath: (p: string) => p } as never;
  const androidSettings = await androidPlugin.parse({
    application: { package: "p", activity: "a", apk: "a.apk", url: "https://example.test/a.apk", sha256: "0".repeat(64) },
    apkDirectory: ".", devices: { tp: { udid: "u" } }, materialisation: { policy: "custom-app", options: { tag: "v1" } }
  }, ctx, { names: [] });
  assert.deepEqual(androidPlugin.materialisation!.inputs(androidSettings), {
    policy: { name: "custom-app", version: "2", options: { tag: "v1" } },
    platform: { provider: "appium-android", package: "p", activity: "a" }
  });
  const iosSettings = await iosPlugin.parse({
    application: { bundleId: "b", app: "b.app" }, devices: { tp: { udid: "u" } }, materialisation: { policy: "custom-app", options: { tag: "v2" } }
  }, ctx, { names: [] });
  assert.deepEqual(iosPlugin.materialisation!.inputs(iosSettings), {
    policy: { name: "custom-app", version: "2", options: { tag: "v2" } },
    platform: { provider: "appium-ios", bundleId: "b" }
  });
});

test("Appium continuation succeeds safely when canonical fails pre-input, and stops conservatively after input dispatch or source loss", async () => {
  const client = Object.freeze({ name: "ios", resolveEntry: () => ({ kind: "application" as const }), resolveTransitionValue: () => undefined });
  const touchModality = { id: touchInputModalityId }, tapModality = { id: touchTapInputModalityId };
  const profiles = [{ id: "p1", modalities: [touchModality] }, { id: "p2", modalities: [tapModality] }];
  const missingList = { id: "urn:loc:list", role: "list", features: [{ id: "f", name: "name", value: "MissingList" }], contexts: [] };
  const buttonLoc = { id: "urn:loc:btn", role: "button", accessibleName: "Files", features: [], contexts: [] };
  const canonical: ResolvedTransitionMaterialization = {
    id: "urn:m:canonical", transitionId: "urn:t:refresh", modality: touchModality,
    steps: [{ id: "s1", kind: "move", moveKind: { id: swipeDownMoveKindId, type: "move" }, locator: missingList }]
  };
  const fallback: ResolvedTransitionMaterialization = {
    id: "urn:m:fallback", transitionId: "urn:t:refresh", modality: tapModality, startLocator: buttonLoc,
    steps: [{ id: "s2", kind: "activation", locator: buttonLoc }]
  };
  const op: TransitionPlanOperation = {
    id: "op:refresh", sequence: 1, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
    entry: { id: "entry", stateId: "from" }, transition: { id: "urn:t:refresh", from: "from", to: "to" },
    from: { id: "from", type: "State" }, to: { id: "to", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: profiles, materializations: [canonical], fallbacks: [fallback] },
    observation: { surface: { id: "s" }, event: { id: "e" }, bindings: [{ id: "b", surfaceId: "s", eventId: "e", requiredInputModalityProfiles: profiles, locators: [buttonLoc] }] }
  };
  const plan: JourneyPlan = { id: "native-fallback", operations: [state, op] };
  const selectInputModality = () => ({ inputModeId: "touch", inputModalityProfile: profiles[0]!, modality: touchModality, materialization: canonical, fallbacks: [fallback] });

  // Case 1: canonical fails locating MissingList BEFORE sending any swipe -> observed-unchanged -> confirmState succeeds -> fallback tap runs, transition remains failed.
  const preInputSession = new NativeSession();
  preInputSession.findElements = async (query) => query.includes("MissingList") ? [] : [{ elementId: "el-1" }];
  const continued = await runJourney({
    plan, inputModes: [{ id: "touch", selectInputModality }],
    executor: appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } }, sessionFactory: async () => preInputSession, assertionTimeoutMs: 0 })
  });
  assert.equal(continued.ok, false, "canonical failure is never concealed by fallback");
  assert.equal(continued.evidence.executions[0]!.operations[1]!.continuedWith, "urn:m:fallback");
  assert.ok(preInputSession.calls.includes("tap"));

  // Case 2: source State disappeared before confirmState -> continuation refused, zero tap sent.
  const lostSourceSession = new NativeSession();
  let stateChecks = 0;
  lostSourceSession.findElements = async (query) => {
    if (query.includes("MissingList")) return [];
    if (query.includes("Account")) return ++stateChecks === 1 ? [{ elementId: "el-state" }] : [];
    return [{ elementId: "el-1" }];
  };
  const refusedSource = await runJourney({
    plan, inputModes: [{ id: "touch", selectInputModality }],
    executor: appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } }, sessionFactory: async () => lostSourceSession, assertionTimeoutMs: 0 })
  });
  assert.equal(refusedSource.evidence.executions[0]!.operations[1]!.continuedWith, undefined);
  assert.match(refusedSource.evidence.executions[0]!.operations[1]!.notContinued ?? "", /the source State was not confirmed again/);
  assert.equal(lostSourceSession.calls.includes("tap"), false);

  // Case 3: canonical dispatches swipeDown which throws -> conservatively marked uncertain -> fallback refused, zero tap sent.
  const postInputSession = new NativeSession();
  postInputSession.swipeDown = async () => { throw new Error("gesture interrupted"); };
  const refusedUncertain = await runJourney({
    plan, inputModes: [{ id: "touch", selectInputModality }],
    executor: appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } }, sessionFactory: async () => postInputSession, assertionTimeoutMs: 0 })
  });
  assert.equal(refusedUncertain.evidence.executions[0]!.operations[1]!.continuedWith, undefined);
  assert.match(refusedUncertain.evidence.executions[0]!.operations[1]!.notContinued ?? "", /native input was already dispatched/);
  assert.equal(postInputSession.calls.includes("tap"), false);

  // Case 4: Android endpoint locators (sourceLocator / destinationLocator) are verified before and after steps.
  const androidSession = new NativeSession();
  const seenQueries: string[] = [];
  androidSession.findElements = async (query) => { seenQueries.push(query); return [{ elementId: "el-a" }]; };
  const androidMat: ResolvedTransitionMaterialization = {
    id: "urn:m:android-ep", transitionId: "urn:t:refresh", modality: tapModality,
    sourceLocator: { id: "urn:loc:src", role: "text", accessibleName: "Src", features: [], contexts: [] },
    destinationLocator: { id: "urn:loc:dst", role: "text", accessibleName: "Dst", features: [], contexts: [] },
    steps: [{ id: "s1", kind: "activation", locator: buttonLoc }]
  };
  const androidRes = await runJourney({
    plan: { id: "android-ep", operations: [state, { ...op, interaction: { kind: "input", requiredInputModalityProfiles: [profiles[1]!], materializations: [androidMat] } }] },
    inputModes: [{ id: "tap", selectInputModality: () => ({ inputModeId: "tap", inputModalityProfile: profiles[1]!, modality: tapModality, materialization: androidMat }) }],
    executor: appiumExecutor({ client, application: { apk: "/a.apk", package: "p", activity: "a" }, devices: { touchpoint: { udid: "em" } }, sessionFactory: async () => androidSession, assertionTimeoutMs: 0 })
  });
  assert.equal(androidRes.ok, true, JSON.stringify(androidRes.errors));
  assert.ok(seenQueries.some((q) => q.includes("Src")));
  assert.ok(seenQueries.some((q) => q.includes("Dst")));
});
