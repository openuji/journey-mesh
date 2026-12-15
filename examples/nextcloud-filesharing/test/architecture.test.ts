import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { loadUjgDocumentGraph, resolveUjgJourneyPath } from "@journey-mesh/model-ujg";
import { journeyMeshPlugin as ujgModelPlugin } from "@journey-mesh/model-ujg/plugin";
import { interpolate, loadSuiteConfig, validateSuite } from "@journey-mesh/host";

const example = new URL("../", import.meta.url);

test("example delegates Nextcloud mechanics and retains only scenario configuration", async () => {
  const config = await readFile(new URL("mesh.yaml", example), "utf8");
  assert.match(config, /@journey-mesh\/vendor-nextcloud\/federated-sharing\/plugin/);
  assert.match(config, /shareCreated: urn:effect:alice-confirm-share/);
  assert.match(config, /shareAccepted: urn:effect:bob-accept-share/);
  assert.ok(!(await readdir(example)).includes("environment.ts"));
});

test("example pins its Nextcloud deployment image to a versioned digest", async () => {
  const { config } = await loadSuiteConfig(new URL("mesh.yaml", example).pathname, {});
  const compose = await readFile(new URL("deployment/compose.yaml", example), "utf8");
  const image = "nextcloud:34.0.2-apache@sha256:e93ccfc952c95f18175f3d297fb2f60c35070c05ca976050c250a9ddab793e75";
  for (const key of ["web-stack", "android-stack", "ios-stack"]) {
    assert.equal(config.services[key].use, "@journey-mesh/vendor-nextcloud/stack/service");
    assert.equal(config.services[key].options.image, image);
    assert.equal(config.services[key].options.expectedVersion, "34.0.2");
  }
  assert.equal(compose.split("image: ${NEXTCLOUD_IMAGE:?").length - 1, 2);
  assert.doesNotMatch(compose, /image: nextcloud:/);
});

test("native Android and iOS scenarios enter Files explicitly and model notification navigation", async () => {
  for (const [file, binding] of [
    ["../ujg/filesharing.android.ujg.yamlld", "nextcloud.android.files"],
    ["../ujg/filesharing.ios.ujg.yamlld", "nextcloud.ios.files"]
  ] as const) {
    const resolved = await resolveUjgJourneyPath(new URL(file, import.meta.url), {
      journeyId: "urn:scenario:bob-remote-share"
    });
    assert.deepEqual(
      [...new Set(resolved.steps.flatMap((step) => (step.entryBinding ? [step.entryBinding.value] : [])))],
      [binding]
    );
    assert.ok(resolved.steps.some((step) => step.source?.references?.graphNodeId === "urn:transition:bob-opens-native-notifications"));
    assert.ok(Object.isFrozen(resolved.steps));
  }
  const iosPath = await resolveUjgJourneyPath(new URL("../ujg/filesharing.ios.ujg.yamlld", import.meta.url), {
    journeyId: "urn:scenario:bob-remote-share"
  });
  const iosNodes = iosPath.steps.map((step) => step.source?.references?.graphNodeId);
  assert.equal(iosNodes.includes("urn:state:bob-shares-navigation-open"), false);
  assert.equal(iosNodes.includes("urn:transition:bob-opens-favorites"), false);
  assert.ok(iosNodes.includes("urn:transition:bob-refreshes-files"));
  const refresh = iosPath.steps.find((step) => step.kind === "required-movement" && step.transition.id === "urn:transition:bob-refreshes-files");
  assert.ok(refresh?.kind === "required-movement", "authored iOS UJG document resolves to an open required-movement with no authored materialisations");
  assert.equal(refresh.observation?.bindings[0]?.locators[0]?.id, "urn:locator:ios-files-tab", "authored Command ObservationBinding stays on the Files tab");
  const { config } = await loadSuiteConfig(new URL("mesh.yaml", example).pathname, {});
  assert.equal(config.executors.ios?.use, "./policies/ios.mjs");
  const iosMaterialisation = (config.executors.ios?.options as Record<string, unknown>)?.materialisation as {
    policy?: string;
    options?: unknown;
  };
  assert.equal(iosMaterialisation?.policy, "nextcloud-ios");
  assert.equal(iosMaterialisation?.options, undefined, "iOS policy must not encode transition-IRI gesture overrides in mesh.yaml");
});

test("browser selection validates without Android or iOS device or app configuration", async () => {
  const config = new URL("../mesh.yaml", import.meta.url);
  assert.deepEqual((await validateSuite(config.pathname, { test: "browser-sharing", env: {} })).tests, ["browser-sharing"]);
  const loaded = await loadSuiteConfig(config.pathname, {});
  assert.equal(loaded.config.tests.length, 3);
  assert.ok(loaded.config.envFiles.every((entry) => !entry.path?.startsWith("./.runtime/")));
  const legacy = await readdir(example);
  assert.ok(!legacy.includes("android.run.ts"));
  assert.ok(!legacy.includes("playwright.config.ts"));
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.scripts["android:local"], undefined);
});

test("tests select isolated packaged stacks and keep ports and directories disjoint", async () => {
  const { config, env } = await loadSuiteConfig(new URL("mesh.yaml", example).pathname, {
    NEXTCLOUD_ANDROID_STACK_HOST: "192.0.2.40",
    NEXTCLOUD_IOS_STACK_HOST: "192.0.2.50"
  });
  assert.deepEqual(config.tests.map((entry) => entry.services), [["web-stack"], ["android-stack", "android-install"], ["ios-stack", "ios-install"]]);
  const web = interpolate(config.services["web-stack"].options, env, "web-stack");
  const native = interpolate(config.services["android-stack"].options, env, "android-stack");
  const ios = interpolate(config.services["ios-stack"].options, env, "ios-stack");
  assert.equal(new Set([web.project, native.project, ios.project]).size, 3);
  assert.equal(new Set([web.directory, native.directory, ios.directory]).size, 3);
  const ports = [web.environment, native.environment, ios.environment].flatMap((value) => {
    const environment = value as Record<string, string>;
    return [environment.NEXTCLOUD_ALICE_PORT, environment.NEXTCLOUD_BOB_PORT];
  });
  assert.equal(new Set(ports).size, 6);
  assert.deepEqual(config.envFiles.map((entry) => entry.path), [
    "./deployment/.env.example",
    "./deployment/.env"
  ]);
});

test("native Android and iOS selections require hosts and share overridden URLs and accounts across components", async () => {
  const path = new URL("mesh.yaml", example).pathname;
  const { config } = await loadSuiteConfig(path, {});
  const stackEnvironment = config.services["android-stack"].options.environment as Record<string, string>;
  assert.throws(() => interpolate(stackEnvironment.NEXTCLOUD_ALICE_HOST, {}, "android-stack"), /NEXTCLOUD_ANDROID_STACK_HOST/);
  await assert.rejects(
    validateSuite(path, { test: "native-recipient-sharing", env: { NEXTCLOUD_ANDROID_STACK_HOST: "", ANDROID_UDID: "emulator-5554" } }),
    /NEXTCLOUD_ANDROID_STACK_HOST/
  );
  const { env } = await loadSuiteConfig(path, {
    NEXTCLOUD_ANDROID_STACK_HOST: "192.0.2.40",
    NEXTCLOUD_ANDROID_ALICE_PORT: "19083",
    NEXTCLOUD_ANDROID_BOB_PORT: "19084",
    NEXTCLOUD_BOB_USER: "custom-bob",
    NEXTCLOUD_BOB_PASSWORD: "custom-password",
    ANDROID_UDID: "emulator-5554"
  });
  // Regression workflows never generate documents, so each native test must have a current committed one.
  const checkNativePreflight = async (testId: string, env: Record<string, string | undefined>) => {
    assert.deepEqual((await validateSuite(path, { test: testId, env })).tests, [testId]);
  };
  await checkNativePreflight("native-recipient-sharing", { ...env });
  // CI binds an already running emulator and Appium server. They must accept the document the managed providers made.
  await checkNativePreflight("native-recipient-sharing", {
    ...env,
    ANDROID_DEVICE_PROVIDER: "@journey-mesh/service-android/external",
    ANDROID_APPIUM_PROVIDER: "@journey-mesh/executor-appium/external",
    APPIUM_URL: "http://127.0.0.1:4723/"
  });
  const stack = interpolate(config.services["android-stack"].options, env, "android-stack") as {
    environment: Record<string, string>;
    services: Record<string, { baseURL: string; username: string; password: string }>;
  };
  const environment = interpolate(config.tests[1].environment!.options, env, "environment") as {
    sharerTouchpoint: { baseURL: string };
    recipientTouchpoint: { baseURL: string };
    recipientUser: { username: string; password: string };
  };
  assert.equal(stack.environment.NEXTCLOUD_ALICE_URL, "http://192.0.2.40:19083");
  assert.equal(stack.environment.NEXTCLOUD_BOB_URL, "http://192.0.2.40:19084");
  assert.equal(environment.sharerTouchpoint.baseURL, stack.services.alice.baseURL);
  assert.equal(environment.recipientTouchpoint.baseURL, stack.services.bob.baseURL);
  for (const name of ["web-native", "android"]) {
    const client = interpolate(config.executors[name].client!.options, env, name) as {
      touchpoints: Record<string, { baseURL: string }>;
      users: Record<string, { username: string; password: string }>;
      entries: Record<string, unknown>;
      transitionValues: Record<string, unknown>;
    };
    assert.equal(client.touchpoints["urn:touchpoint:nextcloud-a"].baseURL, environment.sharerTouchpoint.baseURL);
    assert.equal(client.touchpoints["urn:touchpoint:nextcloud-b"].baseURL, environment.recipientTouchpoint.baseURL);
    assert.equal(client.users["urn:user:bob"].username, stack.services.bob.username);
    assert.equal(client.users["urn:user:bob"].password, stack.services.bob.password);
    if (name === "web-native") assert.equal(client.transitionValues["urn:transition:alice-enters-remote-bob"], "custom-bob@http://192.0.2.40:19084");
    if (name === "android") {
      assert.deepEqual(client.entries["nextcloud.android.files"], {
        kind: "deep-link",
        route: "https://192.0.2.40:19084/app/openFiles"
      });
    }
  }

  const { env: defaultIosEnv } = await loadSuiteConfig(path, {});
  const defaultIosStack = interpolate(config.services["ios-stack"].options, defaultIosEnv, "ios-stack") as {
    environment: Record<string, string>;
  };
  assert.equal(defaultIosStack.environment.NEXTCLOUD_ALICE_URL, "http://host.docker.internal:18085");
  assert.equal(defaultIosStack.environment.NEXTCLOUD_BOB_URL, "http://host.docker.internal:18086");
  await checkNativePreflight("ios-recipient-sharing", {});
  await checkNativePreflight("ios-recipient-sharing", {
    IOS_DEVICE_PROVIDER: "@journey-mesh/service-ios/external",
    IOS_UDID: "00000000-0000-0000-0000-000000000000"
  });
  const { env: iosEnv } = await loadSuiteConfig(path, {
    NEXTCLOUD_IOS_STACK_HOST: "192.0.2.50",
    NEXTCLOUD_IOS_ALICE_PORT: "19085",
    NEXTCLOUD_IOS_BOB_PORT: "19086",
    NEXTCLOUD_BOB_USER: "custom-bob",
    NEXTCLOUD_BOB_PASSWORD: "custom-password"
  });
  await checkNativePreflight("ios-recipient-sharing", { ...iosEnv });
  const iosStack = interpolate(config.services["ios-stack"].options, iosEnv, "ios-stack") as {
    environment: Record<string, string>;
    services: Record<string, { baseURL: string; username: string; password: string }>;
  };
  const iosScenarioEnv = interpolate(config.tests[2].environment!.options, iosEnv, "ios-environment") as {
    sharerTouchpoint: { baseURL: string };
    recipientTouchpoint: { baseURL: string };
    recipientUser: { username: string; password: string };
  };
  assert.equal(iosStack.environment.NEXTCLOUD_ALICE_URL, "http://192.0.2.50:19085");
  assert.equal(iosStack.environment.NEXTCLOUD_BOB_URL, "http://192.0.2.50:19086");
  assert.equal(iosScenarioEnv.sharerTouchpoint.baseURL, iosStack.services.alice.baseURL);
  assert.equal(iosScenarioEnv.recipientTouchpoint.baseURL, iosStack.services.bob.baseURL);
  for (const name of ["web-ios", "ios"]) {
    const client = interpolate(config.executors[name].client!.options, iosEnv, name) as {
      touchpoints: Record<string, { baseURL: string }>;
      users: Record<string, { username: string; password: string }>;
      entries: Record<string, unknown>;
      transitionValues: Record<string, unknown>;
    };
    assert.equal(client.touchpoints["urn:touchpoint:nextcloud-a"].baseURL, iosScenarioEnv.sharerTouchpoint.baseURL);
    assert.equal(client.touchpoints["urn:touchpoint:nextcloud-b"].baseURL, iosScenarioEnv.recipientTouchpoint.baseURL);
    assert.equal(client.users["urn:user:bob"].username, iosStack.services.bob.username);
    assert.equal(client.users["urn:user:bob"].password, iosStack.services.bob.password);
    if (name === "web-ios") assert.equal(client.transitionValues["urn:transition:alice-enters-remote-bob"], "custom-bob@http://192.0.2.50:19086");
    if (name === "ios") {
      assert.deepEqual(client.entries["nextcloud.ios.files"], {
        kind: "deep-link",
        route: "nextcloud://openFiles"
      });
    }
  }
});

test("example delegates Android/iOS/Appium infrastructure lifecycle to the owning packages", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const allDependencies = { ...packageJson.dependencies, ...packageJson.devDependencies };
  assert.ok(!("appium" in allDependencies));
  assert.ok(!("appium-uiautomator2-client" in allDependencies));
  assert.ok(!("appium-xcuitest-driver" in allDependencies));
  assert.ok(!("playwright" in allDependencies));
  assert.ok("@journey-mesh/service-android" in packageJson.dependencies);
  assert.ok("@journey-mesh/service-ios" in packageJson.dependencies);
  assert.ok("@journey-mesh/service-git" in packageJson.dependencies);
  assert.ok("@journey-mesh/executor-appium" in packageJson.dependencies);
  assert.equal(packageJson.scripts["android:apk"], undefined);
  await assert.rejects(readdir(new URL("android/", example)), /ENOENT/);
  await assert.rejects(readdir(new URL("ios/", example)), /ENOENT/);
});

test("Android and iOS device pins and Nextcloud application configs live in mesh.yaml, not separate manifests", async () => {
  const config = new URL("../mesh.yaml", import.meta.url);
  const loaded = await loadSuiteConfig(config.pathname, {});
  const androidRuntime = loaded.config.services.android?.options as Record<string, unknown> | undefined;
  assert.ok(androidRuntime);
  assert.equal(androidRuntime?.api, 35);
  assert.equal(androidRuntime?.deviceProfile, "pixel_6");
  assert.ok(Array.isArray(androidRuntime?.requiredPackages));
  const androidExecutorOptions = loaded.config.executors.android?.options as Record<string, unknown> | undefined;
  assert.ok(androidExecutorOptions?.application);
  assert.equal((androidExecutorOptions?.application as Record<string, unknown>).package, "com.nextcloud.client");
  assert.equal(androidExecutorOptions?.runtimeManifest, undefined);

  const iosRuntime = loaded.config.services.ios?.options as Record<string, unknown> | undefined;
  assert.ok(iosRuntime);
  assert.equal(iosRuntime?.locale, "en-US");
  const iosBuild = loaded.config.services["ios-app"]?.options as Record<string, unknown> | undefined;
  assert.equal(iosBuild?.scheme, "Nextcloud");
  assert.equal(iosBuild?.output, "Build/Products/Debug-iphonesimulator/Nextcloud.app");
  const iosExecutorOptions = loaded.config.executors.ios?.options as Record<string, unknown> | undefined;
  assert.equal((iosExecutorOptions?.application as Record<string, unknown>).bundleId, "it.twsweb.Nextcloud");
  assert.deepEqual(loaded.config.executors.ios?.inputs, {
    application: { service: "ios-app", output: "app" },
    server: { service: "appium-ios", output: "server" },
    devices: { service: "ios", output: "devices" }
  });
});

test("every journey a mesh runs is drawn on the report's journey map from the States it plans", async () => {
  const { dirname, resolve } = await import("node:path");
  const { loadUjgDocumentGraph, toJourneyMapDocument } = await import("@journey-mesh/model-ujg");
  const { selectJourneyMaps } = await import("@journey-mesh/reporter");
  const path = new URL("mesh.yaml", example).pathname;
  for (const item of (await loadSuiteConfig(path, {})).config.tests.flatMap((test) => test.journeys)) {
    const graph = await loadUjgDocumentGraph(resolve(dirname(path), item.source));
    const resolved = await resolveUjgJourneyPath(graph, { journeyId: item.select });
    const selection = selectJourneyMaps({
      segments: [{ id: item.id, journeyId: item.select, executor: item.executor, view: "map" }],
      views: { map: { format: "journey-map", document: toJourneyMapDocument(graph) } },
      plan: { id: resolved.id, operations: resolved.steps.filter((step) => step.kind === "state").map((operation) => ({ ...operation, segment: item.id })) }
    });
    assert.deepEqual(selection.errors, [], item.id);
    assert.equal(selection.maps.length, 1, `${item.id} is drawn`);
  }
});

test("every bundled UJG document contains no authored materialisations and committed generated documents conform to UJG Operability constraints", async () => {
  const compiler = await ujgModelPlugin.create(undefined, {} as never, { extensions: {} });
  const files = (await readdir(new URL("ujg/", example), { recursive: true })).filter((file) => file.endsWith(".ujg.yamlld"));
  assert.ok(files.includes("comparison/nc34.ujg.yamlld"));
  for (const file of files) {
    const graph = await loadUjgDocumentGraph(new URL(`ujg/${file}`, example));
    const hasAuthored = graph.nodes.some((node) => {
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      return types.some((t) => /Materialization/.test(String(t)));
    });
    assert.equal(hasAuthored, false, `${file} must not declare authored materialisations`);
    const resolved = await resolveUjgJourneyPath(graph);
    assert.ok(resolved.steps.length, file);
    assert.equal(resolved.source?.references?.specVersion, "ed");
  }
  const generatedBrowser = await readFile(new URL("generated/browser-sharing.ujg.yamlld", example), "utf8");
  for (const [file, select] of [
    ["ujg/setup.web.ujg.yamlld", "urn:scenario:alice-web-setup"],
    ["ujg/setup.web.ujg.yamlld", "urn:scenario:bob-web-setup"],
    ["ujg/filesharing.ujg.yamlld", "urn:scenario:alice-federated-sharing"],
    ["ujg/filesharing.ujg.yamlld", "urn:scenario:bob-remote-share"]
  ] as const) {
    const plan = await compiler.compile(new URL(file, example).pathname, select, { materialisation: generatedBrowser });
    assert.ok(plan.operations.length > 0, `${file} ${select}`);
  }
});
