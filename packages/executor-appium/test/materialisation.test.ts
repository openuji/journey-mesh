// Pure native recognition (via xmldom + xpath + nativeQueryCompiler), pure policy evaluation, Appium provider,
// observed focus, establishesStart capability checks, and conservative native continuation safety.
import assert from "node:assert/strict";
import test from "node:test";
import {
  keyboardInputModalityId, keyboardTextEntryInputModalityId, swipeDownMoveKindId, touchInputModalityId,
  type ResolvedAccessibleLocator, type ResolvedTransitionMaterialization, type TransitionPlanOperation
} from "@journey-mesh/execution-model";
import { MaterialisationError, type RequiredMovement } from "@journey-mesh/plugin";
import { runJourney, withJourneySession, type JourneyPlan } from "@journey-mesh/runner";
import {
  androidVocabulary, appiumExecutor, appiumLocatorQuery, appiumMaterialisingExecutor, describeNativeNode,
  matchNativeLocator, matchNativeObservation, parseNativeScreen, synthesizeNativeLocator, touchNavigationPolicy,
  touchTapInputModalityId, validateAppiumOperation, type NativeInteractionPolicy
} from "../src/index.js";
import { appiumIosExecutor, appiumIosMaterialisingExecutor, iosVocabulary } from "../src/ios.js";
import { appiumAndroidExecutorPlugin } from "../src/plugin.js";
import { appiumIosExecutorPlugin } from "../src/ios-plugin.js";
import { NativeSession, state } from "./native-harness.js";

const androidXml = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <android.widget.FrameLayout class="android.widget.FrameLayout" displayed="true">
    <android.widget.EditText class="android.widget.EditText" resource-id="com.nextcloud.client:id/password" text="top-secret" password="true" displayed="true" enabled="true" clickable="true" focused="true"/>
    <android.widget.LinearLayout class="android.view.ViewGroup" resource-id="com.nextcloud.client:id/outer" displayed="true">
      <android.widget.LinearLayout class="android.view.ViewGroup" resource-id="com.nextcloud.client:id/notification_buttons" displayed="true">
        <android.widget.Button class="android.widget.Button" resource-id="com.nextcloud.client:id/accept_button" text="Accept" displayed="true" enabled="true" clickable="true"/>
      </android.widget.LinearLayout>
    </android.widget.LinearLayout>
    <android.widget.LinearLayout class="android.view.ViewGroup" resource-id="com.nextcloud.client:id/notification_buttons" displayed="true">
      <android.widget.Button class="android.widget.Button" resource-id="com.nextcloud.client:id/wrong_scope" text="Accept" displayed="true" enabled="true" clickable="true"/>
    </android.widget.LinearLayout>
    <android.widget.Button class="android.widget.Button" text="Hidden" displayed="false" clickable="true"/>
    <android.widget.Button class="android.widget.Button" text="Duplicate" displayed="true" clickable="true"/>
    <android.widget.Button class="android.widget.Button" text="Duplicate" displayed="true" clickable="true"/>
  </android.widget.FrameLayout>
</hierarchy>`;

const iosFilesXml = `<?xml version="1.0" encoding="UTF-8"?>
<AppiumAUT>
  <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true">
    <XCUIElementTypeCollectionView type="XCUIElementTypeCollectionView" name="NCCollectionViewCommon" visible="false" enabled="true" hittable="false"/>
    <XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" name="password" label="Password" value="secret-val" placeholderValue="Password" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeTabBar type="XCUIElementTypeTabBar" name="Tab Bar" visible="true">
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Files" name="Files" traits="Button, Selected" visible="true" enabled="true" hittable="true"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Activity" name="Activity" traits="Button" visible="true" enabled="true" hittable="true"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="More" name="More" visible="true" enabled="true" hittable="true"/>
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
    id: `op:${id}`, sequence: 1, kind: "required-movement", actorId: "bob", touchpointId: "touchpoint",
    entry: { id: "entry", stateId: "urn:state:from" },
    transition: { id, label, from: "urn:state:from", to: "urn:state:to" },
    from: { id: "urn:state:from", type: "State" }, to: { id: "urn:state:to", type: "State" },
    effects: [], requiredInputModalityProfiles: profiles, sourceStates: ["urn:state:from"],
    ...(locators.length ? {
      observation: {
        surface: { id: "urn:surface:cmd" }, event: { id: "urn:event:act" },
        bindings: [{ id: "urn:obs:cmd", surfaceId: "urn:surface:cmd", eventId: "urn:event:act", requiredInputModalityProfiles: profiles, locators }]
      }
    } : {})
  };
}

const refreshListPolicy: NativeInteractionPolicy<Readonly<Record<string, never>>> = {
  name: "refresh-list", version: "1",
  parse: () => ({}),
  canonical({ modality, target, screen }) {
    if (modality === touchInputModalityId && target.name === "Files") {
      const list = screen.nodes.find((n) => n.roles.includes("list") && n.attributes.name === "NCCollectionViewCommon");
      if (list) return { steps: [{ kind: "move", moveKindId: swipeDownMoveKindId, to: list }], expectedStart: describeNativeNode(list) };
    }
    return touchNavigationPolicy.canonical({ platform: screen.platform, modality, target, screen, supportedMoveKinds: [] }, {});
  }
};

test("native XML recognition rejects DOCTYPE/ENTITY and CustomLocator extensions, matches nested contexts, visibility, ambiguity and redacts before XPath", () => {
  assert.throws(() => parseNativeScreen(`<!DOCTYPE x><hierarchy/>`, androidVocabulary, "android"), /DOCTYPE or ENTITY/);
  assert.throws(() => parseNativeScreen(`<!ENTITY e "x"><hierarchy/>`, androidVocabulary, "android"), /DOCTYPE or ENTITY/);
  assert.throws(() => parseNativeScreen(`<hierarchy><unclosed>`, androidVocabulary, "android"), /Invalid native accessibility XML/);
  assert.throws(() => appiumLocatorQuery({ id: "custom", extensions: { css: "#x" }, features: [], contexts: [] }), /CustomLocator extensions/);

  const android = parseNativeScreen(androidXml, androidVocabulary, "android");
  const password = android.nodes.find((node) => node.attributes["resource-id"] === "com.nextcloud.client:id/password")!;
  assert.equal(password.attributes.text, "", "Android password text is redacted");
  assert.equal(password.focused, true);
  assert.deepEqual(matchNativeLocator(android, androidVocabulary, { id: "secret", role: "textbox", accessibleName: "top-secret", features: [], contexts: [] }), [], "XPath cannot match redacted password text");

  // Nested contextLocators equivalence with query-compiler: outer -> notification_buttons matches accept_button, not wrong_scope.
  const nestedAccept: ResolvedAccessibleLocator = {
    id: "nested", role: "button", accessibleName: "Accept", features: [],
    contexts: [
      { id: "outer", role: "android.view.ViewGroup", features: [{ id: "f1", name: "resource-id", value: "com.nextcloud.client:id/outer" }], contexts: [] },
      { id: "inner", role: "android.view.ViewGroup", features: [{ id: "f2", name: "resource-id", value: "com.nextcloud.client:id/notification_buttons" }], contexts: [] }
    ]
  };
  assert.deepEqual(matchNativeLocator(android, androidVocabulary, nestedAccept).map((n) => n.attributes["resource-id"]), ["com.nextcloud.client:id/accept_button"]);

  // Visibility & booleanFeatures validation via nativeQueryCompiler.
  const hidden: ResolvedAccessibleLocator = { id: "h", role: "button", accessibleName: "Hidden", features: [], contexts: [] };
  assert.equal(matchNativeLocator(android, androidVocabulary, hidden).length, 0);
  assert.equal(matchNativeLocator(android, androidVocabulary, hidden, { requireVisible: false }).length, 1);
  assert.throws(() => matchNativeLocator(android, androidVocabulary, { id: "bad", role: "button", features: [{ id: "f", name: "enabled", value: "maybe" }], contexts: [] }), /boolean value for enabled/);

  const dup = android.nodes.find((node) => node.name === "Duplicate")!;
  assert.equal(matchNativeLocator(android, androidVocabulary, { id: "d", role: "button", accessibleName: "Duplicate", features: [], contexts: [] }).length, 2);
  assert.equal(synthesizeNativeLocator(android, androidVocabulary, dup), undefined, "ambiguous nodes never synthesize a locator");

  const ios = parseNativeScreen(iosFilesXml, iosVocabulary, "ios");
  const secure = ios.nodes.find((node) => node.nativeType === "XCUIElementTypeSecureTextField")!;
  assert.equal(secure.attributes.value, "", "iOS secure text value is redacted");
  assert.equal(secure.attributes.label, "", "iOS secure text label is redacted");
  // WebDriverAgent has no `selected` attribute; the state comes from `traits`, and stays unknown without them.
  const selectedOf = (name: string) => ios.nodes.find((node) => node.name === name)!.attributes.selected;
  assert.deepEqual([selectedOf("Files"), selectedOf("Activity"), selectedOf("More")], ["true", "false", undefined]);
  assert.equal(matchNativeLocator(ios, iosVocabulary, { id: "selected-tab", role: "button", accessibleName: "Files", features: [{ id: "f", name: "selected", value: "true" }], contexts: [] }).length, 1);
  assert.deepEqual(matchNativeLocator(ios, iosVocabulary, { id: "secret-ios", role: "textbox", accessibleName: "secret-val", features: [], contexts: [] }), []);
  assert.equal(matchNativeObservation(ios, iosVocabulary, [{ id: "b", surfaceId: "s", eventId: "e", requiredInputModalityProfiles: [], locators: [iosFilesTabLocator] }]).length, 1);
});

test("touch-navigation is pure with no gestures option; provider resolves locators, observed actualPosition and separate fallbacks", async () => {
  assert.throws(() => touchNavigationPolicy.parse({ gestures: {} }), /gestures|unknown|option/i);

  const client = Object.freeze({ name: "native", resolveEntry: () => ({ kind: "application" as const }), resolveTransitionValue: () => undefined });
  const androidSession = new NativeSession();
  androidSession.source = async () => androidXml;
  const androidMat = appiumMaterialisingExecutor({
    client, application: { apk: "/a.apk", package: "p", activity: "a" },
    devices: { touchpoint: { udid: "em-1" } }, sessionFactory: async () => androidSession, assertionTimeoutMs: 0
  }, { policy: touchNavigationPolicy, options: touchNavigationPolicy.parse({}) });

  await withJourneySession({ executor: androidMat.executor, context: { runId: "r", executionId: "e", inputMode: { id: "tap" } } }, async (live) => {
    const accept = movementOf("urn:transition:accept", [androidAcceptLocator], [touchTapInputModalityId], "Accept");
    await live.open(accept);
    const derived = await androidMat.provider.derive(accept, { canonical: touchTapInputModalityId, fallbacks: [] });
    assert.deepEqual(derived.ways?.canonical.steps, [{ kind: "activation", locator: { declared: "urn:locator:android-accept" } }]);
    assert.equal(derived.expectedStart, 'button "Accept"');
    assert.match(derived.actualPosition, /password/, "actualPosition comes from observed focused node, not expectedStart");

    const text = movementOf("urn:transition:password", [{ id: "urn:loc:pw", role: "textbox", features: [{ id: "f", name: "resource-id", value: "com.nextcloud.client:id/password" }], contexts: [] }], [keyboardTextEntryInputModalityId]);
    const textDerived = await androidMat.provider.derive(text, { canonical: keyboardTextEntryInputModalityId, fallbacks: [] });
    assert.equal(textDerived.ways, undefined);

    const expectFailure = (kind: MaterialisationError["failure"]["kind"], promise: Promise<unknown>) =>
      assert.rejects(promise, (err: unknown) => err instanceof MaterialisationError && err.failure.kind === kind);
    await expectFailure("unsupported-interaction", androidMat.provider.derive(accept, { canonical: keyboardInputModalityId, fallbacks: [] }));
    await expectFailure("unknown-intent", androidMat.provider.derive(movementOf("t", [], [touchTapInputModalityId]), { canonical: touchTapInputModalityId, fallbacks: [] }));
    await expectFailure("recognition", androidMat.provider.derive(movementOf("t", [{ id: "m", role: "button", accessibleName: "Absent", features: [], contexts: [] }], [touchTapInputModalityId]), { canonical: touchTapInputModalityId, fallbacks: [] }));
    await expectFailure("unresolved-structure", androidMat.provider.derive(movementOf("t", [{ id: "d", role: "button", accessibleName: "Duplicate", features: [], contexts: [] }], [touchTapInputModalityId]), { canonical: touchTapInputModalityId, fallbacks: [] }));
    assert.equal(androidSession.calls.filter((c) => ["tap", "swipeDown", "setValue"].includes(c)).length, 0, "derive() sends zero physical input");
    return { outcome: { kind: "passed" as const } };
  });

  // iOS: custom pure policy separates swipe-down canonical from touch-tap fallback (with start locator); unfocused screen reports none.
  const iosSession = new NativeSession();
  iosSession.source = async () => iosFilesXml;
  const iosMat = appiumIosMaterialisingExecutor({
    client, application: { app: "/Nextcloud.app", bundleId: "it.twsweb.Nextcloud" },
    devices: { touchpoint: { udid: "sim-1" } }, sessionFactory: async () => iosSession, assertionTimeoutMs: 0
  }, { policy: refreshListPolicy, options: {} });
  const refresh = movementOf("urn:transition:bob-refreshes-files", [iosFilesTabLocator], [touchInputModalityId], "Refresh files");
  assert.deepEqual(iosMat.provider.modalitiesFor(refresh), [touchInputModalityId, touchTapInputModalityId, keyboardTextEntryInputModalityId]);
  await withJourneySession({ executor: iosMat.executor, context: { runId: "r", executionId: "e", inputMode: { id: "touch" } } }, async (live) => {
    await live.open(refresh);
    const derived = await iosMat.provider.derive(refresh, { canonical: touchInputModalityId, fallbacks: [touchTapInputModalityId] });
    assert.deepEqual(derived.ways?.canonical.steps, [{ kind: "move", moveKindId: swipeDownMoveKindId, locator: { role: "list", features: { name: "NCCollectionViewCommon" } } }]);
    assert.equal(derived.ways?.fallbacks.length, 1);
    assert.deepEqual(derived.ways?.fallbacks[0]!.start, { declared: "urn:locator:ios-files-tab" });
    assert.equal(derived.actualPosition, "none (no focused object observed)");
    assert.deepEqual(await iosMat.provider.search(refresh, touchInputModalityId), { none: "Appium iOS does not explore alternative native paths through urn:openuji:input:touch" });
    return { outcome: { kind: "passed" as const } };
  });
});

test("Appium plugins accept { policies } aligned with Playwright, reject unmaterialised touch transitions without open bypass, and implement establishesStart", async () => {
  const custom: NativeInteractionPolicy<Readonly<{ tag: string }>> = {
    name: "custom-app", version: "2",
    parse: (raw) => ({ tag: String(raw.tag ?? "default") }),
    canonical: () => ({ steps: [], expectedStart: "custom" })
  };
  const androidPlugin = appiumAndroidExecutorPlugin({ policies: [custom] });
  const iosPlugin = appiumIosExecutorPlugin({ policies: [custom] });
  const ctx = { configPath: "/mesh.yaml", env: {}, testId: "t", operations: [], requirements: [], resolvePath: (p: string) => p } as never;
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

  const buttonLoc: ResolvedAccessibleLocator = { id: "urn:loc:btn", role: "button", accessibleName: "Go", features: [], contexts: [] };
  const unmaterialisedTouch: TransitionPlanOperation = {
    id: "op:go", sequence: 1, kind: "transition", actorId: "a", touchpointId: "touchpoint",
    entry: { id: "e", stateId: "from" }, transition: { id: "t:go", from: "from", to: "to" },
    from: { id: "from", type: "State" }, to: { id: "to", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: [{ id: "p", modalities: [{ id: touchInputModalityId }] }], materializations: [] },
    observation: { surface: { id: "s" }, event: { id: "e" }, bindings: [{ id: "b", surfaceId: "s", eventId: "e", requiredInputModalityProfiles: [], locators: [buttonLoc] }] }
  };
  assert.throws(() => validateAppiumOperation(unmaterialisedTouch), /requires a TransitionMaterialization/);
  const client = Object.freeze({ name: "ios", resolveEntry: () => ({ kind: "application" as const }), resolveTransitionValue: () => undefined });
  const executor = appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } } });
  assert.equal(executor.establishesStart?.(unmaterialisedTouch, { id: "m1", transitionId: "t:go", modality: { id: touchInputModalityId }, startLocator: buttonLoc, steps: [{ id: "s", kind: "activation", locator: buttonLoc }] }), true);
  assert.equal(executor.establishesStart?.(unmaterialisedTouch, { id: "m2", transitionId: "t:go", modality: { id: touchInputModalityId }, steps: [{ id: "s", kind: "move", moveKind: { id: swipeDownMoveKindId, type: "move" }, locator: buttonLoc }] }), false);
  assert.equal(executor.establishesStart?.(unmaterialisedTouch, { id: "m3", transitionId: "t:go", modality: { id: keyboardInputModalityId }, startLocator: buttonLoc, steps: [{ id: "s", kind: "activation" }] }), false);
});

test("Appium provider does not swallow AbortError from waitReady", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled by test"));
  const client = Object.freeze({ name: "ios", resolveEntry: () => ({ kind: "application" as const }), resolveTransitionValue: () => undefined });
  const { executor, provider } = appiumIosMaterialisingExecutor({
    client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } },
    sessionFactory: async () => new NativeSession(), assertionTimeoutMs: 0
  }, { policy: touchNavigationPolicy, options: {} });
  const settled = await withJourneySession({ executor, context: { runId: "r", executionId: "e", inputMode: { id: "touch" } } }, async () => {
    const abortSession = new NativeSession();
    abortSession.findElements = async () => { throw new DOMException("aborted", "AbortError"); };
    const inner = appiumIosMaterialisingExecutor({
      client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } },
      sessionFactory: async () => abortSession, assertionTimeoutMs: 0
    }, { policy: touchNavigationPolicy, options: {} });
    await withJourneySession({ executor: inner.executor, context: { runId: "r", executionId: "e", inputMode: { id: "touch" } } }, async () => {
      await assert.rejects(inner.provider.derive(movementOf("t", [iosFilesTabLocator], [touchInputModalityId]), { canonical: touchInputModalityId, fallbacks: [] }), /aborted/);
      return { outcome: { kind: "passed" as const } };
    });
    assert.ok(provider);
    return { outcome: { kind: "passed" as const } };
  });
  assert.equal(settled.outcome.kind, "passed");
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

  const preInputSession = new NativeSession();
  preInputSession.findElements = async (query) => query.includes("MissingList") ? [] : [{ elementId: "el-1" }];
  const continued = await runJourney({
    plan, inputModes: [{ id: "touch", selectInputModality }],
    executor: appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } }, sessionFactory: async () => preInputSession, assertionTimeoutMs: 0 })
  });
  assert.equal(continued.ok, false, "canonical failure is never concealed by fallback");
  assert.equal(continued.evidence.executions[0]!.operations[1]!.continuedWith, "urn:m:fallback");
  assert.ok(preInputSession.calls.includes("tap"));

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

  const postInputSession = new NativeSession();
  postInputSession.swipeDown = async () => { throw new Error("gesture interrupted"); };
  const refusedUncertain = await runJourney({
    plan, inputModes: [{ id: "touch", selectInputModality }],
    executor: appiumIosExecutor({ client, application: { app: "/App.app", bundleId: "b" }, devices: { touchpoint: { udid: "sim" } }, sessionFactory: async () => postInputSession, assertionTimeoutMs: 0 })
  });
  assert.equal(refusedUncertain.evidence.executions[0]!.operations[1]!.continuedWith, undefined);
  assert.match(refusedUncertain.evidence.executions[0]!.operations[1]!.notContinued ?? "", /native input was already dispatched/);
  assert.equal(postInputSession.calls.includes("tap"), false);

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
