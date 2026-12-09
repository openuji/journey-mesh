import assert from "node:assert/strict";
import test from "node:test";
import { keyboardTextEntryInputModalityId, type TransitionPlanOperation } from "@openuji/journey-execution-model";
import {
  appiumExecutor,
  appiumCommandForModality,
  appiumLocatorQuery,
  appiumObservationQuery,
  touchInputModalityId,
  touchTapInputModalityId
} from "../src/index.js";
import { runJourney } from "@openuji/journey-runner";
import { binding, client, inputModalityProfile, locator, NativeSession, plan, selecting, state, transition } from "./native-harness.js";

const options = (session: NativeSession) => ({
  client,
  application: { apk: "/application.apk", package: "test.application", activity: "test.Activity" },
  devices: { touchpoint: { udid: "device-1" } },
  sessionFactory: async () => session,
  assertionTimeoutMs: 0
});

test("native query and modality compilation are deterministic", () => {
  const before = structuredClone(locator);
  assert.equal(appiumLocatorQuery(locator), appiumLocatorQuery(locator));
  assert.deepEqual(locator, before);
  assert.equal(appiumCommandForModality(touchTapInputModalityId), "tap");
  assert.equal(appiumCommandForModality(keyboardTextEntryInputModalityId), "type");
  assert.throws(() => appiumCommandForModality("unsupported"), /does not support/);
});

test("native queries support Android hint attributes exposed for web form controls", () => {
  assert.equal(appiumLocatorQuery({
    id: "account-field",
    role: "textbox",
    features: [{ id: "account-hint", name: "hint", value: "Account name or email" }],
    contexts: []
  }), "//*[(@class='android.widget.EditText') and @hint='Account name or email' and @displayed='true']");
});

test("native queries quote apostrophes and refuse non-boolean flags and keyed surface instances", () => {
  assert.equal(appiumLocatorQuery({ id: "quoted", features: [{ id: "text", name: "text", value: "Don't" }], contexts: [] }), `//*[@text="Don't" and @displayed='true']`);
  assert.throws(() => appiumLocatorQuery({ id: "flag", features: [{ id: "flag", name: "clickable", value: "yes" }], contexts: [] }), /requires a boolean value for clickable/);
  const keyed = { ...binding, surfaceInstanceResolver: { id: "resolver", instanceKeyFeature: { id: "key", name: "text", value: "row" } } };
  assert.throws(() => appiumObservationQuery([keyed]), /does not support SurfaceInstanceResolver resolver/);
});

test("Appium owns fresh installation, Chrome reset, deterministic application entry, and text input", async () => {
  const session = new NativeSession();
  let capabilities: Readonly<Record<string, unknown>> | undefined;
  const result = await runJourney({
    plan,
    inputModes: [selecting("inputMode")],
    executor: appiumExecutor({ ...options(session), sessionFactory: async (input) => { capabilities = input.capabilities; return session; } })
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(capabilities?.["appium:fullReset"], true);
  assert.equal(capabilities?.["appium:noReset"], false);
  assert.equal(capabilities?.["appium:udid"], "device-1");
  assert.equal(capabilities?.["appium:noSign"], undefined);
  assert.deepEqual(session.calls, [
    "activate:test.application",
    "find", "find", "type:alice", "close"
  ]);
});

test("complete construction values reach the Appium session", async () => {
  const session = new NativeSession();
  let input: Record<string, unknown> | undefined;
  const result = await runJourney({
    plan,
    inputModes: [selecting("inputMode")],
    executor: appiumExecutor({
      ...options(session),
      application: { apk: "/built.apk", package: "test.application", activity: "test.Activity" },
      devices: { touchpoint: { udid: "emulator-5556" } },
      connection: { hostname: "127.0.0.1", port: 4799, path: "/" },
      preserveApkSignature: true,
      sessionFactory: async (value) => { input = value; return session; }
    })
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const capabilities = input?.capabilities as Record<string, unknown>;
  assert.equal(capabilities["appium:app"], "/built.apk");
  assert.equal(capabilities["appium:udid"], "emulator-5556");
  assert.equal(capabilities["appium:noSign"], true);
  assert.equal(input?.port, 4799);
});

test("an executor without its APK or its package and activity is refused when constructed", () => {
  assert.throws(() => appiumExecutor({ ...options(new NativeSession()), application: { apk: "", package: "p", activity: "a" } }), /requires an APK/);
  assert.throws(() => appiumExecutor({ ...options(new NativeSession()), application: { apk: "/a.apk", package: "p", activity: "" } }), /requires package and activity/);
});

test("declared materializations are refused, not tapped past", async () => {
  const touch = { id: "urn:material:touch", transitionId: "username", modality: { id: touchTapInputModalityId }, steps: [{ id: "urn:step:tap", kind: "activation" as const }] };
  const executor = appiumExecutor(options(new NativeSession()));
  const withMaterialization = (materializations: [typeof touch]): TransitionPlanOperation => ({
    ...transition,
    interaction: { kind: "input", requiredInputModalityProfiles: [inputModalityProfile], materializations }
  });
  assert.throws(() => executor.describeOperation!(withMaterialization([touch])), /Appium does not perform TransitionMaterialization urn:material:touch \(urn:openuji:input:touch-tap\) yet/);
  assert.throws(
    () => executor.describeOperation!({
      ...transition,
      interaction: { kind: "input", requiredInputModalityProfiles: [{ id: "touch", modalities: [{ id: touchInputModalityId }] }], materializations: [] }
    }),
    /Appium does not perform urn:openuji:input:touch yet/
  );
  assert.doesNotThrow(() => executor.describeOperation!(withMaterialization([{ ...touch, modality: { id: "observability:keyboard" } }])));
  const session = new NativeSession();
  // Declared through the selected modality, so the runner passes it on and the executor is the one that refuses it.
  const declared = { ...touch, modality: inputModalityProfile.modalities[0]! };
  const result = await runJourney({
    plan: { id: "plan", operations: [state, withMaterialization([declared])] },
    inputModes: [{ id: "selected", selectInputModality: () => ({ inputModeId: "selected", inputModalityProfile, modality: inputModalityProfile.modalities[0]!, materialization: declared }) }],
    executor: appiumExecutor(options(session))
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /Appium does not perform TransitionMaterialization urn:material:touch \(urn:openuji:input-modality:keyboard-text-entry\) yet/);
  assert.equal(session.calls.some((call) => call.startsWith("type:")), false, session.calls.join(","));
});
