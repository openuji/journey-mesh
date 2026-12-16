// When a generated document is accepted, what makes it outdated, and how it is published. The executor is a fixture.
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { materialiseSuite, prepareSuite, runSuite, validateSuite, withManualEnvironment, type MaterialiseOptions } from "../src/index.js";
import { publication, readMaterialisation } from "../src/materialisation/record.js";
import { itemsSource, materialisableProject, type Json } from "./support/materialisable-project.js";

async function project(t: TestContext, change?: (config: Json) => void) {
  const created = await materialisableProject(change);
  t.after(() => rm(created.directory, { recursive: true, force: true }));
  return { ...created, materialise: (options: MaterialiseOptions = {}) => materialiseSuite(created.config, options) };
}

const materialised = (id: string, path: string) => ({ id, path, kind: "materialised" as const, failures: [], unusedOptions: [] });

test("the document of a test is generated once and then performed, each input mode with its own part of it", async (t) => {
  const { config, path, materialise, generated, events } = await project(t);
  const authoredBefore = await Promise.all(["item.json", "order.json"].map((name) => readFile(path(name), "utf8")));
  await assert.rejects(runSuite(config), new RegExp(`no materialisation at .*buy\\.yaml; run journey-mesh materialise --test buy`));
  assert.deepEqual(await events(), [], "no service is started");
  assert.deepEqual(await generated(), [], "test execution does not generate expectations");

  assert.deepEqual(await materialise(), { errors: [], tests: [materialised("buy", path("generated/buy.yaml"))] });
  const modes = (way: string) => ["environment", "session", ...["Open", "Add", "Pay"].map((name) => `${name} first ${way}`)];
  const performed = ["service", ...modes("keyboard"), ...modes("pointer"), "released"];
  assert.deepEqual(await events(), performed);
  assert.deepEqual(await generated(), ["buy.yaml", "buy.yaml.<digest>.json"]);
  assert.deepEqual(await Promise.all(["item.json", "order.json"].map((name) => readFile(path(name), "utf8"))), authoredBefore, "authored UJG sources remain unchanged");

  assert.equal((await runSuite(config)).ok, true);
  assert.deepEqual(await events(), performed);
  assert.deepEqual(await validateSuite(config), { tests: ["buy"] });
});

test("a Command that names no input modality is refused without a materialisation and performed with one", async (t) => {
  const { config, configure, materialise } = await project(t);
  await configure((raw) => { delete raw.tests.buy.materialisation; });
  await assert.rejects(validateSuite(config), /Test buy requires user interaction and needs a materialisation: path generated with journey-mesh materialise/);
  await configure(() => {});
  await materialise();
  assert.equal((await runSuite(config)).ok, true);
});

type Change = Readonly<{ config?: (raw: Json) => void; file?: readonly [string, string]; env?: Record<string, string> }>;
const buy = (change: (test: Json) => void) => ({ config: (raw: Json) => change(raw.tests.buy) });

/** Everything a document depends on, and the name under which a change of it is reported. */
const outdating: Readonly<Record<string, Change>> = {
  "the source of journey order": { file: ["order.json", itemsSource("Pay").replace('"messageValue":"Pay"', '"messageValue":"Pay now"')] },
  "the selection of journey order": { ...buy((item) => { item.journeys[1].select = "urn:scenario:other"; }), file: ["order.json", itemsSource("Pay").replace('{"id":"urn:scenario:linear","type":"Scenario"}', '{"id":"urn:scenario:linear","type":"Scenario"},{"id":"urn:scenario:other","type":"Scenario"},{"id":"urn:step:other","type":"Step","scenario":"urn:scenario:other","subject":"urn:state:app"}')] },
  "the resolver of journey item": buy((item) => { item.journeys[0].resolver = { use: "scenario", policies: {} }; }),
  "the executor of journey order": { config: (raw) => { raw.executors.other = raw.executors.web; raw.tests.buy.journeys[1].executor = "other"; } },
  "the order of the journeys": buy((item) => item.journeys.reverse()),
  "the model": { config: (raw) => { raw.model.options = { conditionAssumptions: [] }; } },
  "the modality selector of journey item in input mode keyboard": { config: (raw) => { raw.modalitySelectors.keyboard.options.fallbackModalities = []; } },
  "the policy of executor web": { config: (raw) => { raw.executors.web.options.policy = { items: "stops" }; } },
  "the screen of executor web": { config: (raw) => { raw.executors.web.options.screen = "large"; } },
  "the client of executor web": { config: (raw) => { raw.executors.web.client.options.structure.start = "/list"; } },
  "the environment": buy((item) => { item.environment.options.structure.account = "guest"; }),
  "service shop": { file: ["items.txt", "pear"] },
  "service stock": { config: (raw) => { raw.services.stock = { ...raw.services.shop }; raw.services.shop.dependsOn = ["stock"]; } }
};

/** What changes from one machine, build or run to the next, without changing what users meet. */
const harmless: Readonly<Record<string, Change>> = {
  "a port": { config: (raw) => { raw.services.shop.options.port = 9090; } },
  "a password": { env: { SHOP_PASSWORD: "second" } },
  "a source SHA": { config: (raw) => { raw.services.shop.options.sourceSha = "def"; } },
  "a timeout": buy((item) => { item.timeoutMs = 5_000; }),
  "the output directory": { config: (raw) => { raw.outputDir = "elsewhere"; } },
  "another test": { config: (raw) => { raw.tests.other = { ...raw.tests.buy, materialisation: "./generated/other.yaml" }; } },
  "the page itself": { file: ["page.txt", "second"] }
};

test("a document is outdated as soon as anything it depends on changes, and the change is named", async (t) => {
  for (const [name, { config: change = () => {}, file, env = {} }] of Object.entries(outdating)) await t.test(name, async (t) => {
    const { config, configure, write, materialise, events } = await project(t);
    await materialise();
    await events();
    await configure(change);
    if (file) await write(...file);
    await assert.rejects(runSuite(config, { env }), (error: Error) => {
      const [, named] = /is outdated, because (.*) changed; run journey-mesh materialise --test buy$/.exec(error.message) ?? [];
      assert.ok(named?.split(", ").includes(name), error.message);
      return true;
    });
    assert.deepEqual(await events(), [], "no service is started");
  });
  for (const [name, { config: change = () => {}, file, env = {} }] of Object.entries(harmless)) await t.test(`not by ${name}`, async (t) => {
    const { config, configure, write, materialise } = await project(t);
    await materialise();
    await configure(change);
    if (file) await write(...file);
    assert.deepEqual(await validateSuite(config, { test: "buy", env }), { tests: ["buy"] });
  });
});

test("only digests of the configured values are stored, except for the options of the policy", async (t) => {
  const { path, configure, materialise } = await project(t);
  await configure((raw) => { raw.executors.web.options.policy = { menus: "items" }; });
  await materialise();
  const { record } = (await readMaterialisation(path("generated/buy.yaml")))!;
  assert.deepEqual(record!.policies, [{ executor: "web", name: "fixture", version: "1", options: { menus: "items" } }]);
  assert.doesNotMatch(JSON.stringify(record), /8080|first"|abc|plain|apple|member/);
});

test("components that do not say what they decide, or cannot derive anything, are refused by name", async (t) => {
  const refused = async (change: (raw: Json) => void, message: RegExp) => {
    const { config, configure, materialise, events } = await project(t);
    await materialise();
    await events();
    await configure(change);
    await assert.rejects(materialise(), message);
    await assert.rejects(validateSuite(config), message);
    assert.deepEqual(await events(), []);
  };
  await refused((raw) => { raw.services.shop.use = "./silent.mjs"; }, /The plugin of service shop does not declare structureInputs/);
  await refused((raw) => { raw.executors.web = { use: "./native.mjs" }; }, /journeys item, order run on executor web \(\.\/native\.mjs\), which has no materialisation mode/);
});

test("an interrupted publication leaves the previous generation or the new one, and a test accepts either", async (t) => {
  const { config, path, write, materialise, generated, events } = await project(t);
  await materialise();
  await write("page.txt", "second");
  await materialise({ test: "buy", materialisation: path("generated/next.yaml") });
  const next = (await readMaterialisation(path("generated/next.yaml")))!;
  await events();
  const performs = async () => { assert.equal((await runSuite(config, { inputMode: "pointer" })).ok, true); return (await events()).find((line) => line.startsWith("Open")); };

  const target = path("generated/buy.yaml"), record = "buy.yaml.<digest>.json";
  const [recorded, committed, cleaned, ...others] = publication(target, next.document, next.record!);
  assert.equal(await performs(), "Open first pointer");
  await recorded!();
  assert.equal(await performs(), "Open first pointer");
  await committed!();
  assert.equal(await performs(), "Open second pointer");
  assert.deepEqual((await generated()).filter((name) => name.startsWith("buy")), ["buy.yaml", record, record]);
  await cleaned!();
  assert.equal(await performs(), "Open second pointer");
  assert.deepEqual(await generated(), ["buy.yaml", record, "next.yaml", "next.yaml.<digest>.json"]);
  assert.equal(others.length, 0);
});

test("a run that only repeats a document replaces what is recorded about it", async (t) => {
  const { config, path, configure, materialise, generated } = await project(t);
  await materialise();
  const { document } = (await readMaterialisation(path("generated/buy.yaml")))!;
  await configure((raw) => { raw.executors.web.options.screen = "large"; });
  await materialise();
  assert.equal((await readMaterialisation(path("generated/buy.yaml")))!.document, document);
  assert.deepEqual(await generated(), ["buy.yaml", "buy.yaml.<digest>.json"]);
  await validateSuite(config);
});

test("only a document that was generated for the same test is replaced", async (t) => {
  const { config, path, write, materialise, events } = await project(t);
  await materialise();
  await events();
  const target = path("generated/buy.yaml"), bytes = await readFile(target, "utf8");
  const refused = async (message: RegExp) => {
    await assert.rejects(materialise(), message);
    await assert.rejects(validateSuite(config), message);
    assert.deepEqual(await events(), []);
  };
  await write("generated/buy.yaml", `${bytes}# edited\n`);
  await refused(/buy\.yaml.* is not as journey-mesh generated it/);
  assert.equal(await readFile(target, "utf8"), `${bytes}# edited\n`);

  const [written] = publication(target, bytes, { ...(await (async () => { await write("generated/buy.yaml", bytes); return readMaterialisation(target); })())!.record!, test: "sell" });
  await written!();
  await refused(/buy\.yaml was generated for test sell/);
});

test("each test is published on its own", async (t) => {
  const { config, path, materialise, generated, events } = await project(t, (raw) => {
    raw.executors.other = { ...raw.executors.web, options: { unknown: "Pay" } };
    const { journeys } = raw.tests.buy;
    raw.tests = { returns: { ...raw.tests.buy, materialisation: "./generated/returns.yaml", journeys: journeys.map((item: Json) => ({ ...item, executor: "other" })) }, ...raw.tests };
    raw.tests.plain = { ...raw.tests.buy, materialisation: undefined };
  });
  const { tests, errors } = await materialise();
  assert.deepEqual(errors, []);
  assert.ok(tests[0]!.kind === "failed");
  assert.deepEqual([tests[0]!.id, tests[0]!.error.message], ["returns", "nothing is known about Pay"]);
  assert.deepEqual(tests.slice(1), [materialised("buy", path("generated/buy.yaml"))], "a test without a path is none of its business");
  assert.deepEqual(await generated(), ["buy.yaml", "buy.yaml.<digest>.json"]);
  assert.deepEqual((await events()).filter((line) => line === "service" || line === "released"), ["service", "released"], "the tests share their services");
  assert.equal((await runSuite(config, { test: "buy" })).ok, true);
});

test("a service that does not start leaves every test without a document", async (t) => {
  const { configure, materialise, generated } = await project(t);
  await configure((raw) => { raw.services.shop.options.fail = true; });
  const { tests: [buy], errors } = await materialise();
  assert.ok(buy!.kind === "failed");
  assert.match(buy!.error.message, /services\.shop: no room for it/);
  assert.deepEqual(errors.map(({ message }) => message), [buy!.error.message]);
  assert.deepEqual(await generated(), []);
});

test("nothing shared is used again after a test whose resources were not confirmed as released", async (t) => {
  const { materialise, generated, events } = await project(t, (raw) => {
    raw.cleanupTimeoutMs = 50;
    raw.tests.buy.environment.options.stuck = true;
    raw.tests.sell = { ...raw.tests.buy, materialisation: "./generated/sell.yaml" };
  });
  const { tests, errors } = await materialise();
  assert.deepEqual(tests.map(({ kind }) => kind), ["failed", "failed"]);
  assert.ok(tests[1]!.kind === "failed");
  assert.match(tests[1]!.error.message, /Stopped after test buy: resource disposal is unknown/);
  assert.equal(errors[0]!.message, tests[1]!.error.message);
  assert.equal((await events()).filter((line) => line === "session").length, 1);
  assert.deepEqual(await generated(), []);
});

test("a failure of the intended way is reported, and the document still declares it", async (t) => {
  const { config, configure, materialise, events } = await project(t);
  const broken = (raw: Json) => { raw.executors.web.options.broken = ["first keyboard"]; raw.tests.buy.inputModes.pop(); };
  await configure(broken);
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "materialised", JSON.stringify(buy));
  assert.deepEqual(buy!.failures.map(({ inputMode, transition, message }) => [inputMode, transition, message]), ["Open", "Add", "Pay"].map((name) => ["keyboard", name, "first keyboard is broken"]));
  await events();
  assert.equal((await runSuite(config)).ok, false);
  assert.deepEqual((await events()).slice(3, 5), ["Open first keyboard", "Open first pointer"]);
  await configure((raw) => { broken(raw); delete raw.executors.web.options.broken; });
  assert.equal((await runSuite(config)).ok, true);
});

test("an input mode that was not prepared is refused", async (t) => {
  const { config, configure, materialise } = await project(t);
  await configure((raw) => { raw.tests.buy.inputModes.pop(); });
  await materialise();
  await configure(() => {});
  await assert.rejects(validateSuite(config), /has nothing for urn:transition:open in input mode pointer/);
  assert.deepEqual(await validateSuite(config, { inputMode: "keyboard" }), { tests: ["buy"] });
});

test("paths are checked before anything else", async (t) => {
  const { config, configure, materialise } = await project(t);
  await configure((raw) => { raw.tests.sell = { ...raw.tests.buy, materialisation: "generated/../generated/buy.yaml" }; });
  await assert.rejects(materialise({ test: "buy" }), /Tests buy and sell have the same materialisation generated\/buy\.yaml/);
  await configure((raw) => { raw.tests.buy.materialisation = "${HOME}/buy.yaml"; });
  await assert.rejects(validateSuite(config), /tests\.buy\.materialisation cannot refer to environment variables/);
  await configure((raw) => { delete raw.tests.buy.materialisation; });
  await assert.rejects(materialise(), /No test names a materialisation to generate/);
  await assert.rejects(materialise({ test: "buy" }), /Test buy names no materialisation to generate/);
});

test("a manual walkthrough needs no document, and test preflight refuses interactive tests without a materialisation path", async (t) => {
  const { config, configure } = await project(t);
  const visited: string[] = [];
  await withManualEnvironment(config, { test: "buy" }, async ({ inputMode }) => { visited.push(inputMode); });
  assert.deepEqual(visited, ["keyboard"]);
  await configure((raw) => { delete raw.tests.buy.materialisation; });
  await assert.rejects(validateSuite(config), /Test buy requires user interaction and needs a materialisation: path generated with journey-mesh materialise/);
});

test("refused source confirmation or uncertain fallback prevents provider search even when same-modality discovery is permitted", async (t) => {
  // 1. Prepared fallback present + same-modality search permitted, but confirmState fails -> neither fallback nor search runs.
  {
    const { configure, materialise, events } = await project(t);
    await configure((raw) => {
      raw.executors.web.options.broken = ["first keyboard"];
      raw.executors.web.options.failConfirm = true;
      raw.executors.web.options.searchFinds = true;
      raw.tests.buy.inputModes.pop();
    });
    const { tests: [buy] } = await materialise();
    assert.ok(buy!.kind === "failed");
    assert.match(buy!.error.message, /the source State was not confirmed again: source urn:state:start disappeared/);
    const log = await events();
    assert.ok(!log.some((line) => line.startsWith("search ")), `provider.search must not run: ${log.join(", ")}`);
    assert.ok(!log.includes("Open first pointer"), `prepared fallback must not run: ${log.join(", ")}`);
  }

  // 2. No prepared fallback (fallbackModalities: []) + same-modality search IS permitted, but confirmState fails -> search is prevented.
  {
    const { configure, materialise, events } = await project(t);
    await configure((raw) => {
      raw.modalitySelectors.keyboard.options.fallbackModalities = [];
      raw.executors.web.options.broken = ["first keyboard"];
      raw.executors.web.options.failConfirm = true;
      raw.executors.web.options.searchFinds = true;
      raw.tests.buy.inputModes.pop();
    });
    const { tests: [buy] } = await materialise();
    assert.ok(buy!.kind === "failed");
    assert.match(buy!.error.message, /the source State was not confirmed again: source urn:state:start disappeared/);
    const log = await events();
    assert.ok(!log.some((line) => line.startsWith("search ")), `provider.search must not run when source confirmation fails: ${log.join(", ")}`);
  }

  // 3. Prepared pointer fallback runs and fails uncertain -> search is prevented.
  {
    const { configure, materialise, events } = await project(t);
    await configure((raw) => {
      raw.executors.web.options.broken = ["first keyboard"];
      raw.executors.web.options.brokenUncertain = ["first pointer"];
      raw.executors.web.options.searchFinds = true;
      raw.tests.buy.inputModes.pop();
    });
    const { tests: [buy] } = await materialise();
    assert.ok(buy!.kind === "failed");
    assert.match(buy!.error.message, /the application may have changed: activation was sent/);
    const log = await events();
    assert.ok(log.includes("Open first pointer"));
    assert.ok(!log.some((line) => line.startsWith("search ")), `provider.search must not run after uncertain fallback: ${log.join(", ")}`);
  }

  // 4. Prepared pointer fallback fails observed-unchanged, then 2nd confirmState fails -> search is prevented.
  {
    const { configure, materialise, events } = await project(t);
    await configure((raw) => {
      raw.executors.web.options.broken = ["first keyboard", "first pointer"];
      raw.executors.web.options.failConfirm = 2;
      raw.executors.web.options.searchFinds = true;
      raw.tests.buy.inputModes.pop();
    });
    const { tests: [buy] } = await materialise();
    assert.ok(buy!.kind === "failed");
    assert.match(buy!.error.message, /the source State was not confirmed again/);
    const log = await events();
    assert.ok(log.includes("Open first pointer"));
    assert.ok(!log.some((line) => line.startsWith("search ")), `provider.search must not run when re-confirmation fails: ${log.join(", ")}`);
  }
});

test("execution-only custom modality selectors fail materialise preflight but remain usable for prepared test execution", async (t) => {
  const { config, configure, write, materialise, events } = await project(t);
  const fullSelector = `
    export const journeyMeshPlugin = {
      kind: "modality-selector",
      parse: (options) => options,
      create: () => ({
        id: "custom-kb",
        selectInputModality: (operation) => {
          const mat = operation.interaction.materializations.find((item) => item.modality.id === "observability:keyboard");
          return { inputModeId: "custom-kb", modality: mat.modality, materialization: mat, fallbacks: operation.interaction.fallbacks ?? [] };
        },
        selectModalities: () => ({ canonical: "observability:keyboard", fallbacks: ["observability:keyboard"] })
      })
    };`;
  const execOnlySelector = `
    export const journeyMeshPlugin = {
      kind: "modality-selector",
      parse: (options) => options,
      create: () => ({
        id: "custom-kb",
        selectInputModality: (operation) => {
          const mat = operation.interaction.materializations.find((item) => item.modality.id === "observability:keyboard");
          return { inputModeId: "custom-kb", modality: mat.modality, materialization: mat, fallbacks: operation.interaction.fallbacks ?? [] };
        }
      })
    };`;
  await write("custom-selector.mjs", fullSelector);
  await configure((raw) => {
    raw.modalitySelectors.keyboard = { use: "./custom-selector.mjs", options: {} };
    raw.tests.buy.inputModes.pop();
  });
  const generated = await materialise();
  assert.equal(generated.tests[0]!.kind, "materialised");
  await events();

  // Switch the selector to execution-only (same module path & options, omitting selectModalities).
  // Node caches ESM module URLs, so use a fresh file for materialise rejection and an execution-only variant for prepared test execution.
  await write("exec-only-selector.mjs", execOnlySelector);
  await configure((raw) => {
    raw.modalitySelectors.keyboard = { use: "./exec-only-selector.mjs", options: {} };
    raw.tests.buy.inputModes.pop();
  });
  await assert.rejects(materialise(), /input mode keyboard cannot select modalities for materialisation/);
  assert.deepEqual(await events(), [], "materialise preflight fails before any service starts");

  // Execution-only selector executes a prepared test whose materialisation record matches its configuration.
  const execOnlyConfig = await project(t);
  await execOnlyConfig.write("selector-v1.mjs", `
    let includePrepare = true;
    export const setMode = (v) => { includePrepare = v; };
    export const journeyMeshPlugin = {
      kind: "modality-selector",
      parse: (options) => options,
      create: () => ({
        id: "custom-kb",
        selectInputModality: (operation) => {
          const mat = operation.interaction.materializations.find((item) => item.modality.id === "observability:keyboard");
          return { inputModeId: "custom-kb", modality: mat.modality, materialization: mat, fallbacks: operation.interaction.fallbacks ?? [] };
        },
        ...(includePrepare ? { selectModalities: () => ({ canonical: "observability:keyboard", fallbacks: ["observability:keyboard"] }) } : {})
      })
    };`);
  await execOnlyConfig.configure((raw) => {
    raw.modalitySelectors.keyboard = { use: "./selector-v1.mjs", options: {} };
    raw.tests.buy.inputModes.pop();
  });
  assert.equal((await execOnlyConfig.materialise()).tests[0]!.kind, "materialised");
  const mod = await import(new URL(`file://${execOnlyConfig.path("selector-v1.mjs")}`).href) as { setMode(v: boolean): void };
  mod.setMode(false);
  assert.deepEqual(await validateSuite(execOnlyConfig.config), { tests: ["buy"] });
  assert.equal((await runSuite(execOnlyConfig.config)).ok, true);
});

test("model authority rejects unoffered modalities returned by a custom selectModalities", async (t) => {
  const { configure, write, materialise } = await project(t);
  await write("bad-selector.mjs", `
    export const journeyMeshPlugin = {
      kind: "modality-selector",
      parse: (options) => options,
      create: () => ({
        id: "bad",
        selectInputModality: () => { throw new Error("unused"); },
        selectModalities: () => ({ canonical: "urn:openuji:input:touch", fallbacks: [] })
      })
    };`);
  await configure((raw) => {
    raw.modalitySelectors.keyboard = { use: "./bad-selector.mjs", options: {} };
    raw.tests.buy.inputModes.pop();
  });
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "failed");
  assert.match(buy!.error.message, /chose modality urn:openuji:input:touch, which is not available to materialise/);
});

test("shared services are parsed once across multi-test materialise and suite preflight", async (t) => {
  const { config, materialise, events } = await project(t, (raw) => {
    raw.services.shop.options.logParse = true;
    raw.tests.sell = { ...raw.tests.buy, materialisation: "./generated/sell.yaml" };
  });
  await materialise();
  assert.equal((await events()).filter((line) => line === "parse-service").length, 1, "materialise parses shared service once");
  assert.deepEqual(await validateSuite(config), { tests: ["buy", "sell"] });
  assert.equal((await events()).filter((line) => line === "parse-service").length, 1, "validateSuite parses shared service once");
});
