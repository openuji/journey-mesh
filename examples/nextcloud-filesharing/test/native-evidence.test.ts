import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { materialiseSuite, runSuite } from "@journey-mesh/host";
import { journeyMeshPlugin as ujgModelPlugin } from "@journey-mesh/model-ujg/plugin";
import { buildReport, parseReportConfig } from "@journey-mesh/reporter";
import type { AndroidAccessibilityReport } from "@journey-mesh/report-android";

test("two Android executors publish independent captures and rebuild reports for their own operations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "android-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modulePath = (name: string) => fileURLToPath(import.meta.resolve(name));
  const observer = (reportId: string) => ({
    use: modulePath("@journey-mesh/observer-android-accessibility/plugin"), options: { reportId }
  });
  const executor = (udid: string, ids: string[]) => ({
    use: fileURLToPath(new URL("./fixtures/android-executor.mjs", import.meta.url)), options: { udid }, observers: ids.map(observer)
  });
  const source = fileURLToPath(new URL("../ujg/setup.android.ujg.yamlld", import.meta.url));
  const journeys = ["first", "second"].map((id) => ({ id, executor: id, source, select: "urn:scenario:bob-android-setup" }));
  const config = {
    kind: "suite", outputDir: "run", model: { use: modulePath("@journey-mesh/model-ujg/plugin") },
    executors: { first: executor("one", ["one-a", "one-b"]), second: executor("two", ["two"]) },
    modalitySelectors: { touch: { use: modulePath("@journey-mesh/modality-selectors/plugin"), options: {
      id: "touch", modalityPreference: ["urn:openuji:input-modality:keyboard-text-entry", "urn:openuji:input:touch-tap"]
    } } },
    tests: { sharing: { materialisation: "generated/sharing.ujg.yamlld", journeys, inputModes: [{ id: "touch", journeys: { first: "touch", second: "touch" } }] } }
  };
  const path = join(directory, "mesh.yaml");
  await writeFile(path, JSON.stringify(config));
  const mat = await materialiseSuite(path);
  assert.equal(mat.tests[0]!.kind, "materialised", JSON.stringify(mat));
  const run = await runSuite(path);
  const [record] = run.tests;
  assert.equal(run.ok, true, JSON.stringify(record.result.errors));
  const output = join(directory, "run");
  const report = await buildReport(output, { config: parseReportConfig({ report: { interpreters: [{ use: modulePath("@journey-mesh/report-android") }] } }) });
  assert.equal(report.tests[0].data.length, 3);

  for (const contentType of ["application/xml", "image/png"]) {
    const name = record.files.find((file) => file.contentType === contentType)!.name;
    const copies = record.files.filter((file) => file.name === name);
    assert.equal(copies.length, 2);
    assert.notEqual(copies[0].href, copies[1].href);
    const [first, second] = await Promise.all(copies.map((file) => readFile(join(output, file.href))));
    assert.notDeepEqual(first, second);
  }
  for (const data of report.tests[0].data) {
    const derived: AndroidAccessibilityReport = JSON.parse(await readFile(join(output, data.href), "utf8"));
    const owner = data.observer === "two" ? "second" : "first";
    const owned = record.plan.operations.filter((op) => op.segment === owner).map((op) => op.id);
    assert.ok(owned.length > 0);
    const metric = record.observers.find((output) => output.id === data.observer)!.measurements[0];
    assert.equal(metric.status, "available");
    assert.deepEqual(metric.scope.operationIds, owned);
    assert.deepEqual(derived.items.filter((item) => item.status === "checked").map((item) => item.operationId), owned);
    assert.ok(derived.items.every((item) => owned.includes(item.operationId) || item.status === "not-applicable"));
  }
});

test("iOS Bob scenario harness materialises and executes swipe-down refresh on NCCollectionViewCommon while observing the Files tab", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ios-refresh-harness-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modulePath = (name: string) => fileURLToPath(import.meta.resolve(name));
  const iosExecutorPath = join(directory, "ios-executor.mjs");
  const envPath = join(directory, "stub-env.mjs");
  await writeFile(envPath, `
export const journeyMeshPlugin = {
  kind: "environment", parse: () => ({}), structureInputs: () => ({}),
  verifiedEffects: () => ["urn:effect:bob-accept-share"],
  create: () => ({ verifyEffect() {} })
};
`);
  await writeFile(iosExecutorPath, `
import { touchNavigationPolicy } from ${JSON.stringify(modulePath("@journey-mesh/executor-appium"))};
import { appiumIosExecutor, appiumIosMaterialisingExecutor } from ${JSON.stringify(modulePath("@journey-mesh/executor-appium/ios"))};
import { appiumIosObservationContract } from ${JSON.stringify(modulePath("@journey-mesh/executor-appium/observation"))};
import { appendFile } from "node:fs/promises";

const xml = \`<?xml version="1.0" encoding="UTF-8"?>
<AppiumAUT>
  <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true">
    <XCUIElementTypeButton type="XCUIElementTypeButton" name="accountSwitcher" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeButton type="XCUIElementTypeButton" label="Notifications" name="Notifications" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeButton type="XCUIElementTypeButton" label="Close" name="Close" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" label="You received report.pdf as a remote share from @alice" visible="true"/>
    <XCUIElementTypeButton type="XCUIElementTypeButton" label="Accept" name="Accept" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeCollectionView type="XCUIElementTypeCollectionView" name="NCCollectionViewCommon" visible="false" enabled="true" hittable="false">
      <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" label="report" accessible="true" visible="true"/>
    </XCUIElementTypeCollectionView>
    <XCUIElementTypeTabBar type="XCUIElementTypeTabBar" name="Tab Bar" visible="true">
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Files" name="Files" visible="true" enabled="true" hittable="true"/>
    </XCUIElementTypeTabBar>
  </XCUIElementTypeApplication>
</AppiumAUT>\`;

function options(settings, context) {
  let accepted = false;
  let refreshed = false;
  const record = (entry) => appendFile(context.resolvePath(settings.log), entry + "\\n");
  return {
    assertionTimeoutMs: 500, pollIntervalMs: 10,
    application: { app: "Nextcloud.app", bundleId: "it.twsweb.Nextcloud" },
    devices: Object.fromEntries(context.operations.map((op) => [op.touchpointId, { udid: "SIM-HARNESS" }])),
    client: { resolveEntry: () => ({ kind: "deep-link", url: "nextcloud://openFiles" }), resolveTransitionValue: () => undefined },
    sessionFactory: async () => ({
      id: "SIM-HARNESS",
      openDeepLink() {}, activateApplication() {}, close() {},
      async findElements(value) {
        if (value.includes("remote share") && accepted) return [];
        if (value.includes("report") && !value.includes("remote share") && !refreshed) return [];
        if (value.includes("NCCollectionViewCommon")) return [{ elementId: "list:NCCollectionViewCommon" }];
        if (value.includes("Accept")) return accepted ? [] : [{ elementId: "btn:Accept" }];
        if (value.includes("Notifications")) return [{ elementId: "btn:Notifications" }];
        if (value.includes("Close")) return [{ elementId: "btn:Close" }];
        if (value.includes("Files")) return [{ elementId: "btn:Files" }];
        return [{ elementId: "el:other" }];
      },
      async tap(elementId) {
        await record("tap:" + elementId);
        if (elementId === "btn:Accept") accepted = true;
      },
      async swipeDown(elementId) {
        await record("swipeDown:" + elementId);
        refreshed = true;
      },
      async source() { return xml; }
    })
  };
}

export const journeyMeshPlugin = {
  kind: "executor", observationContract: appiumIosObservationContract,
  parse: (raw) => raw,
  create: (settings, context) => appiumIosExecutor(options(settings, context)),
  materialisation: {
    inputs: ({ policyOptions }) => ({ policy: { name: touchNavigationPolicy.name, version: touchNavigationPolicy.version, options: policyOptions }, platform: { harness: "ios" } }),
    create: (settings, context) => appiumIosMaterialisingExecutor(options(settings, context), {
      policy: touchNavigationPolicy, options: touchNavigationPolicy.parseOptions(settings.policyOptions)
    })
  }
};
`);
  const source = fileURLToPath(new URL("../ujg/filesharing.ios.ujg.yamlld", import.meta.url));
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, JSON.stringify({
    kind: "suite", outputDir: "run",
    model: { use: modulePath("@journey-mesh/model-ujg/plugin") },
    executors: {
      ios: {
        use: iosExecutorPath,
        options: {
          log: "actions.log",
          policyOptions: {
            gestures: {
              "urn:transition:bob-refreshes-files": {
                moveKind: "urn:openuji:move:swipe-down",
                target: { role: "list", features: { name: "NCCollectionViewCommon" } }
              }
            }
          }
        }
      }
    },
    modalitySelectors: {
      touch: { use: modulePath("@journey-mesh/modality-selectors/plugin"), options: { id: "touch", modalityPreference: ["urn:openuji:input:touch"] } }
    },
    tests: {
      "ios-bob": {
        materialisation: "generated/ios-bob.ujg.yamlld",
        environment: { use: envPath },
        journeys: [{ id: "bob", executor: "ios", source, select: "urn:scenario:bob-remote-share" }],
        inputModes: [{ id: "touch", journeys: { bob: "touch" } }]
      }
    }
  }));

  const mat = await materialiseSuite(configPath);
  assert.equal(mat.tests[0]!.kind, "materialised", JSON.stringify(mat));
  const generatedText = await readFile(join(directory, "generated/ios-bob.ujg.yamlld"), "utf8");
  const compiler = await ujgModelPlugin.create(undefined, {} as never, { extensions: {} });
  const compiled = await compiler.compile(source, "urn:scenario:bob-remote-share", { materialisation: generatedText });
  const refresh = compiled.operations.find((op) => op.kind === "transition" && op.transition.id === "urn:transition:bob-refreshes-files");
  assert.ok(refresh?.kind === "transition" && refresh.interaction.kind === "input");
  assert.equal(refresh.observation?.bindings[0]?.locators[0]?.id, "urn:locator:ios-files-tab", "observed Command stays on Files tab");
  assert.equal(refresh.interaction.materializations[0]?.steps[0]?.moveKind?.id, "urn:openuji:move:swipe-down");
  assert.equal(refresh.interaction.materializations[0]?.steps[0]?.locator?.role, "list");
  assert.ok(refresh.interaction.materializations[0]?.steps[0]?.locator?.features.some((f) => f.name === "name" && f.value === "NCCollectionViewCommon"));

  await rm(join(directory, "actions.log"), { force: true });
  const run = await runSuite(configPath);
  assert.equal(run.ok, true, JSON.stringify(run.tests[0]?.result));
  const actions = (await readFile(join(directory, "actions.log"), "utf8")).trim().split("\n");
  assert.deepEqual(actions, ["tap:btn:Notifications", "tap:btn:Accept", "tap:btn:Close", "swipeDown:list:NCCollectionViewCommon"]);
});
