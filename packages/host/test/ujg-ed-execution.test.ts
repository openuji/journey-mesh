// Editor's-draft UJG plans, compiled by the model plugin and run by the runner against a recording executor that
// simulates a frontend: each entry binding shows a set of States, each transition changes it, and an assertion fails
// on a State that is not shown.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import type { TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { ModelCompileRequest } from "@journey-mesh/plugin";
import { runJourney, type JourneyExecutor, type RunResult } from "@journey-mesh/runner";
import { keyboardOnlyModalitySelector } from "../../modality-selectors/src/index.js";
import { compileUjgJourneyPlan, type UjgDocument } from "../../model-ujg/src/index.js";
import { dialogSelect, websiteSelect, withSelect } from "../../model-ujg/test/support/resolvers.js";
import { suiteRecipe } from "../src/execute.js";
import { materialiseSuite, prepareSuite, runSuite, validateSuite } from "../src/index.js";
import { journeyMeshPlugin as websiteExtension } from "./fixtures/ujg-website-extension.js";
import { copyWithoutMaterializations, stripMaterializationsFromDocument, stubMaterialisationSource } from "./support/derived-ujg.js";

type Frontend = Readonly<{ entries: Record<string, string[]>; transitions: Record<string, { remove?: string[]; add?: string[] }> }>;
type Event = { event: "open" | "state" | "transition" | "control-flow"; actor: string; id: string; binding?: string; materialization?: string };

const executable = (name: string) => fileURLToPath(new URL(`../../model-ujg/test/fixtures/ed/executable/${name}`, import.meta.url));

function simulatedFrontend(frontend: Frontend, events: Event[]): JourneyExecutor {
  const screens = new Map<string, Set<string>>();
  const visible = (actor: string) => screens.get(actor) ?? new Set<string>();
  return {
    name: "simulated-frontend",
    createSession() {
      return {
        start() {}, close() {},
        openEntry(operation) {
          const opening = operation.entryOpening ?? { entry: operation.entry, entryBinding: operation.entryBinding! };
          events.push({ event: "open", actor: operation.actorId, id: opening.entry.id, binding: opening.entryBinding.value });
          screens.set(operation.actorId, new Set(frontend.entries[opening.entryBinding.value] ?? []));
        },
        assertState(operation) {
          events.push({ event: "state", actor: operation.actorId, id: operation.state.id });
          if (!visible(operation.actorId).has(operation.state.id)) throw new Error(`${operation.state.id} is not shown`);
        },
        performTransition(operation, decision) {
          events.push({ event: "transition", actor: operation.actorId, id: operation.transition.id, ...(decision?.materialization ? { materialization: decision.materialization.id } : {}) });
          const effect = frontend.transitions[operation.transition.id] ?? {};
          const screen = new Set(visible(operation.actorId));
          for (const id of effect.remove ?? []) screen.delete(id);
          for (const id of effect.add ?? []) screen.add(id);
          screens.set(operation.actorId, screen);
        },
        recordControlFlow(operation) { events.push({ event: "control-flow", actor: operation.actorId, id: operation.transition.id }); }
      };
    }
  };
}

/** Chooses the keyboard modality every transition requires, with its declared materialization when there is one. */
function selectInputModality(operation: TransitionPlanOperation) {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  const inputModalityProfile = operation.interaction.requiredInputModalityProfiles?.[0];
  if (!inputModalityProfile) throw new Error(`Transition ${operation.transition.id} has no required InputModalityProfile`);
  const modality = inputModalityProfile.modalities[0]!;
  const materialization = operation.interaction.materializations.find((item) => item.modality.id === modality.id);
  return { inputModeId: "keyboard", inputModalityProfile, modality, ...(materialization ? { materialization } : {}) };
}

async function runFixture(name: string, select: string, frontend: Frontend, request?: ModelCompileRequest) {
  const ext = await websiteExtension.create(undefined, {} as never);
  const resolvers = Object.fromEntries(Object.entries(ext.resolvers ?? {}).map(([key, resolver]) => [`test/${key}`, resolver]));
  const plan = await compileUjgJourneyPlan(executable(name), {
    journeyId: select, resolvers,
    ...(request?.resolver ? { resolver: request.resolver } : {}),
    ...(request?.checks?.length ? { checks: request.checks } : {})
  });
  const events: Event[] = [];
  const run = await runJourney({ runId: "run", plan, inputModes: [{ id: "keyboard", selectInputModality }], executor: simulatedFrontend(frontend, events) });
  return { run, events, opened: events.filter((event) => event.event === "open").map((event) => `${event.actor} ${event.binding}`) };
}

const outcome = (run: RunResult) => run.executions.map((execution) => execution.outcome.kind);

test("a continuation into a bound entry opens nothing: one opening for the session", async () => {
  const { run, events, opened } = await runFixture("continuation.yamlld", "urn:scenario:wizard", {
    entries: { app: ["urn:s:home"] },
    transitions: { "urn:t:go": { remove: ["urn:s:home"], add: ["urn:s:step-two"] }, "urn:t:finish": { remove: ["urn:s:step-two"], add: ["urn:s:done"] } }
  });
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:p:ann app"]);
  assert.deepEqual(events.map((event) => `${event.event} ${event.id}`), [
    "open urn:e:app", "state urn:s:home", "transition urn:t:go", "control-flow urn:t:to-wizard", "state urn:s:step-two", "transition urn:t:finish", "state urn:s:done"
  ]);
});

test("Alice, Bob, Alice: one opening for Alice, one for Bob, none when Alice returns", async () => {
  const { run, opened, events } = await runFixture("alice-bob-alice.yamlld", "urn:scenario:handover", {
    entries: { "alice.home": ["urn:s:alice-a"], "bob.home": ["urn:s:bob-a"] },
    transitions: Object.fromEntries(["alice", "bob"].flatMap((who) => [
      [`urn:t:${who}-done`, { remove: [`urn:s:${who}-a`], add: [`urn:s:${who}-b`] }], [`urn:t:${who}-c`, { remove: [`urn:s:${who}-b`], add: [`urn:s:${who}-c`] }]
    ]))
  });
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:p:alice alice.home", "urn:p:bob bob.home"]);
  assert.deepEqual(events.filter((event) => event.actor === "urn:p:alice").map((event) => `${event.event} ${event.id}`).slice(-3), ["state urn:s:alice-b", "transition urn:t:alice-c", "state urn:s:alice-c"]);
});

test("co-present children: the frame opens once and both children are checked", async () => {
  const { run, events, opened } = await runFixture("frame.yamlld", "urn:scenario:page", { entries: { frame: ["urn:s:left", "urn:s:right"] }, transitions: {} }, withSelect([{ observe: "urn:s:left" }, { observe: "urn:s:right" }]));
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:p:ann frame"]);
  assert.deepEqual(events.filter((event) => event.event === "state").map((event) => event.id), ["urn:s:left", "urn:s:right"]);
});

const header: Frontend = {
  entries: { "site.page": ["urn:state:overview", "urn:state:footer", "urn:state:header"] },
  transitions: { "urn:ct:open-category": { remove: ["urn:state:overview"], add: ["urn:state:category"] } }
};
const browse: ModelCompileRequest = withSelect([
  { observe: "urn:state:overview" }, { observe: "urn:state:footer" }, { observe: "urn:state:header" },
  { target: "urn:state:category" },
  { observe: "urn:state:footer" }, { observe: "urn:state:header" }
]);

test("the sticky header opens a category with its own materialization; header and footer stay; no hidden navigation", async () => {
  const { run, events, opened } = await runFixture("header.yamlld", "urn:scenario:browse", header, browse);
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:persona:reader site.page"]);
  assert.deepEqual(events.map((event) => `${event.event} ${event.id}`), [
    "open urn:entry:page", "state urn:state:overview", "state urn:state:footer", "state urn:state:header",
    "transition urn:ct:open-category", "state urn:state:category", "state urn:state:footer", "state urn:state:header"
  ]);
  assert.equal(events.find((event) => event.event === "transition")!.materialization, "urn:material:from-header");
});

test("a wrong destination or a lost retained header fails the run", async () => {
  const wrong = await runFixture("header.yamlld", "urn:scenario:browse", { ...header, transitions: { "urn:ct:open-category": {} } }, browse);
  assert.deepEqual(outcome(wrong.run), ["failed"]);
  assert.equal(wrong.events.at(-1)!.id, "urn:state:category");
  const lost = await runFixture("header.yamlld", "urn:scenario:browse", { ...header, transitions: { "urn:ct:open-category": { remove: ["urn:state:overview", "urn:state:header"], add: ["urn:state:category"] } } }, browse);
  assert.deepEqual(outcome(lost.run), ["failed"]);
  assert.equal(lost.events.at(-1)!.id, "urn:state:header");
});

const website: Frontend = {
  entries: { "site.website": ["urn:state:overview", "urn:state:navigation"] },
  transitions: { "urn:ct:open-category": { remove: ["urn:state:overview"], add: ["urn:state:category"] }, "urn:t:submit": { remove: ["urn:state:category"], add: ["urn:state:sent"] } }
};

const websiteRequest = withSelect([
  { observe: "urn:state:overview" },
  websiteSelect[0], { observe: "urn:state:navigation" },
  websiteSelect[1], { observe: "urn:state:navigation" }
]);

test("the website with explicit retention observations: one opening, Open Category from the retained Header, then Submit; the Header at every checkpoint", async () => {
  const { run, events, opened } = await runFixture("website.yamlld", "urn:scenario:website", website, websiteRequest);
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:persona:visitor site.website"]);
  assert.deepEqual(events.map((event) => `${event.event} ${event.id}`), [
    "open urn:entry:website", "state urn:state:overview", "state urn:state:navigation",
    "transition urn:ct:open-category", "state urn:state:category", "state urn:state:navigation",
    "transition urn:t:submit", "state urn:state:sent", "state urn:state:navigation"
  ]);
});

test("the website fails on a wrong destination, a missing Header or a wrong state after Submit", async () => {
  const failing = async (transitions: Frontend["transitions"]) => {
    const { run, events } = await runFixture("website.yamlld", "urn:scenario:website", { ...website, transitions: { ...website.transitions, ...transitions } }, websiteRequest);
    assert.deepEqual(outcome(run), ["failed"]);
    return events.at(-1)!.id;
  };
  assert.equal(await failing({ "urn:ct:open-category": {} }), "urn:state:category");
  assert.equal(await failing({ "urn:ct:open-category": { remove: ["urn:state:overview", "urn:state:navigation"], add: ["urn:state:category"] } }), "urn:state:navigation");
  assert.equal(await failing({ "urn:t:submit": { remove: ["urn:state:category"], add: ["urn:state:overview"] } }), "urn:state:sent");
});

const dialog: Frontend = {
  entries: { "site.dialog-page": ["urn:state:page"] },
  transitions: {
    "urn:inv:open-share": { remove: ["urn:state:page"], add: ["urn:state:dialog"] },
    "urn:t:close": { remove: ["urn:state:dialog"], add: ["urn:state:page"] }
  }
};

test("invocation path: opens page entry once, invokes Share dialog without opening bound dialog entry, closes and observes page again", async () => {
  const { run, events, opened } = await runFixture("dialog.yamlld", "urn:scenario:share", dialog, withSelect(dialogSelect));
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:persona:visitor site.dialog-page"]);
  assert.deepEqual(events.map((event) => `${event.event} ${event.id}`), [
    "open urn:entry:app", "state urn:state:page",
    "transition urn:inv:open-share", "state urn:state:dialog",
    "transition urn:t:close", "state urn:state:page"
  ]);
  assert.equal(events.find((event) => event.event === "transition" && event.id === "urn:inv:open-share")!.materialization, "urn:material:open-share");
});

test("invocation path fails if the dialog never opens or if the page is not observable after closing", async () => {
  const missingDialog = await runFixture("dialog.yamlld", "urn:scenario:share", { ...dialog, transitions: { ...dialog.transitions, "urn:inv:open-share": {} } }, withSelect(dialogSelect));
  assert.deepEqual(outcome(missingDialog.run), ["failed"]);
  assert.equal(missingDialog.events.at(-1)!.id, "urn:state:dialog");
  const missingPageAfterClose = await runFixture("dialog.yamlld", "urn:scenario:share", { ...dialog, transitions: { ...dialog.transitions, "urn:t:close": { remove: ["urn:state:dialog"] } } }, withSelect(dialogSelect));
  assert.deepEqual(outcome(missingPageAfterClose.run), ["failed"]);
  assert.equal(missingPageAfterClose.events.at(-1)!.id, "urn:state:page");
});

const checkout: Frontend = {
  entries: { "site.catalog": ["urn:state:catalog-page"], "site.checkout": ["urn:state:checkout-page"] },
  transitions: { "urn:out:checkout": { remove: ["urn:state:catalog-page"], add: ["urn:state:checkout-page"] } }
};

test("OutgoingTransition: opens the catalog once, navigates to checkout without opening its bound entry, and observes only the checkout page", async () => {
  const { run, events, opened } = await runFixture("outgoing-navigation.yamlld", "urn:scenario:checkout", checkout);
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:persona:shopper site.catalog"]);
  assert.deepEqual(events.map((event) => `${event.event} ${event.id}`), [
    "open urn:entry:catalog", "state urn:state:catalog-page", "transition urn:out:checkout", "state urn:state:checkout-page"
  ]);
  assert.equal(events.find((event) => event.event === "transition")!.materialization, "urn:material:checkout");

  const stayed = await runFixture("outgoing-navigation.yamlld", "urn:scenario:checkout", { ...checkout, transitions: { "urn:out:checkout": {} } });
  assert.deepEqual(outcome(stayed.run), ["failed"]);
  assert.equal(stayed.events.at(-1)!.id, "urn:state:checkout-page");
});

const loginBase = "https://example.com/ujg/scenario/login#";
const reuseBase = "https://example.com/ujg/scenario/reuse#";
const packages = fileURLToPath(new URL("../../", import.meta.url));
const ujgModelPlugin = join(packages, "model-ujg/src/plugin.ts");
const modalityPlugin = join(packages, "modality-selectors/src/plugin.ts");
const focusExtension = join(packages, "focus/src/extension.ts");
const executorFixture = fileURLToPath(new URL("./fixtures/materialising-executor.mjs", import.meta.url));
const runnerEntry = import.meta.resolve("@journey-mesh/runner");

/**
 * Writes a simulated executor plugin whose sessions each drive one simulated application. `app` is module source
 * defining `createApp(settings)`, which returns `open(binding)`, `shows(stateId)`, `perform(operation)` and
 * `describe()`. Every asserted State is passed to the check observers.
 */
async function writeSimulatedExecutor(dir: string, name: string, app: string): Promise<string> {
  const path = join(dir, `${name}.mjs`);
  await writeFile(path, `
import { dispatchObservers } from ${JSON.stringify(runnerEntry)};
${app}
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "sim-check" },
  parse(options) { return options; },
  create(settings, _context, { observers }) {
    return {
      name: ${JSON.stringify(name)},
      createSession({ context }) {
        const app = createApp(settings);
        return {
          start() {}, close() {},
          openEntry(operation) { app.open((operation.entryOpening ?? { entryBinding: operation.entryBinding }).entryBinding.value); },
          async assertState(operation) {
            if (!app.shows(operation.state.id)) throw new Error("State " + operation.state.id + " not shown (" + app.describe() + ")");
            await dispatchObservers(observers, (obs) => obs.observeOperation?.({
              execution: { runId: context.runId, executionId: context.executionId, inputMode: context.inputMode, plan: context.plan }, operation
            }), { ...context.observerDispatch, hook: "observeOperation:state-asserted" });
          },
          performTransition(operation) { app.perform(operation); },
          recordControlFlow() {}
        };
      }
    };
  },
  ${stubMaterialisationSource("journeyMeshPlugin.create(settings, context, deps)")}
};
`);
  return path;
}

/** Writes a simulated focus-check observer: every check placed at an asserted State passes, or none is reported with `omit`. */
async function writeSimulatedCheckObserver(dir: string): Promise<string> {
  const path = join(dir, "sim-obs.mjs");
  await writeFile(path, `
export const journeyMeshPlugin = {
  kind: "executor-observer",
  observationContract: { id: "sim-check" },
  parse(options) { return options; },
  verifiedChecks() { return ["urn:openuji:check:focus-restore"]; },
  create(settings) {
    const results = [];
    return {
      observer: {
        name: "sim-focus-obs",
        observeOperation({ execution, operation }) {
          if (settings.omit) return;
          for (const check of execution.plan.checks ?? []) {
            if (check.at === operation.id) results.push({ checkId: check.id, executionId: execution.executionId, status: "passed" });
          }
        }
      },
      output: () => ({ id: "sim-focus-obs", kind: "sim-check", measurements: [], evidence: {}, errors: [], checks: results })
    };
  }
};
`);
  return path;
}

test("example-05 runs both successful and expected-failure login over the same Submit Command; opposite outcomes fail", async () => {
  const submitSuccess: Frontend = {
    entries: { "login.page": [`${loginBase}credentials`] },
    transitions: {
      [`${loginBase}accept-credentials`]: { remove: [`${loginBase}credentials`], add: [`${loginBase}authenticated`] },
      [`${loginBase}reject-credentials`]: { remove: [`${loginBase}credentials`], add: [`${loginBase}authenticated`] }
    }
  };
  const submitFailure: Frontend = {
    entries: { "login.page": [`${loginBase}credentials`] },
    transitions: {
      [`${loginBase}accept-credentials`]: { remove: [`${loginBase}credentials`], add: [`${loginBase}login-error`] },
      [`${loginBase}reject-credentials`]: { remove: [`${loginBase}credentials`], add: [`${loginBase}login-error`] }
    }
  };

  const okSuccess = await runFixture("example-05.yamlld", `${loginBase}successful-login`, submitSuccess);
  assert.deepEqual(outcome(okSuccess.run), ["passed"]);
  const failSuccess = await runFixture("example-05.yamlld", `${loginBase}successful-login`, submitFailure);
  assert.deepEqual(outcome(failSuccess.run), ["failed"]);
  assert.equal(failSuccess.events.at(-1)!.id, `${loginBase}authenticated`);

  const okFailure = await runFixture("example-05.yamlld", `${loginBase}failed-login`, submitFailure);
  assert.deepEqual(outcome(okFailure.run), ["passed"]);
  const failFailure = await runFixture("example-05.yamlld", `${loginBase}failed-login`, submitSuccess);
  assert.deepEqual(outcome(failFailure.run), ["failed"]);
  assert.equal(failFailure.events.at(-1)!.id, `${loginBase}login-error`);
});

test("host prepareSuite/validateSuite isolate case and segment assumptions for the same Scenario and reject invalid/conflicting/extension matches", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-ujg-cond-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const reuseDoc = await copyWithoutMaterializations(executable("example-04-conditional.yamlld"), dir);
  const shippingPath = [`${reuseBase}shipping-address`, `${reuseBase}enter-address`];
  const billingPath = [`${reuseBase}billing-address`, `${reuseBase}enter-address`];
  const writeSuite = async (name: string, modelOptions: Record<string, unknown>, tests: Record<string, unknown>, extraModel: Record<string, unknown> = {}) => {
    const configPath = join(dir, `${name}.yaml`);
    await writeFile(configPath, stringify({
      kind: "suite",
      outputDir: join(dir, `out-${name}`),
      model: { use: ujgModelPlugin, options: modelOptions, ...extraModel },
      modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
      executors: { web: { use: executorFixture, options: { name: "web", log: "events.jsonl" } } },
      tests
    }));
    return configPath;
  };

  const suitePath = await writeSuite("isolated", {
    conditionAssumptions: [
      { test: "express-case", segment: "checkout", select: `${reuseBase}checkout`, stepPath: shippingPath, conditions: { [`${reuseBase}express`]: true } },
      { test: "express-case", segment: "checkout", select: `${reuseBase}checkout`, stepPath: billingPath, conditions: { [`${reuseBase}standard`]: true } },
      { test: "standard-case", segment: "seg-a", select: `${reuseBase}checkout`, conditions: { [`${reuseBase}standard`]: true } },
      { test: "standard-case", segment: "seg-b", select: `${reuseBase}checkout`, conditions: { [`${reuseBase}express`]: true } },
      // Conjunctive selector mismatch (wrong select) must not match standard-case/seg-a.
      { test: "standard-case", segment: "seg-a", select: `${reuseBase}address`, conditions: { [`${reuseBase}standard`]: false } }
    ]
  }, {
    "express-case": {
      materialisation: "generated/express-case.ujg.yamlld",
      journeys: [{ id: "checkout", source: reuseDoc, select: `${reuseBase}checkout`, executor: "web" }],
      inputModes: [{ id: "kb", journeys: { checkout: "keyboard" } }]
    },
    "standard-case": {
      materialisation: "generated/standard-case.ujg.yamlld",
      journeys: [
        { id: "seg-a", source: reuseDoc, select: `${reuseBase}checkout`, executor: "web" },
        { id: "seg-b", source: reuseDoc, select: `${reuseBase}checkout`, executor: "web" }
      ],
      inputModes: [{ id: "kb", journeys: { "seg-a": "keyboard", "seg-b": "keyboard" } }]
    }
  });
  const matIsolated = await materialiseSuite(suitePath);
  assert.ok(matIsolated.tests.every((item) => item.kind === "materialised"), JSON.stringify(matIsolated));

  const validated = await validateSuite(suitePath);
  assert.deepEqual(validated.tests, ["express-case", "standard-case"]);

  // Subset run compiles only express-case without failing on unmatched entries.
  const subset = suiteRecipe(await prepareSuite(suitePath, { test: "express-case" }));
  const expressMoves = subset.tests[0]!.compiled.plan.operations
    .filter((op) => op.kind === "transition")
    .map((op) => op.transition.id);
  assert.deepEqual(expressMoves, [
    `${reuseBase}choose-express`, `${reuseBase}save-express-shipping`,
    `${reuseBase}choose-standard`, `${reuseBase}save-standard-billing`
  ]);

  // Segment isolation within one test compiling the same Scenario twice.
  const full = suiteRecipe(await prepareSuite(suitePath));
  const standardPlan = full.tests.find((item) => item.id === "standard-case")!.compiled.plan;
  const segAMoves = standardPlan.operations
    .filter((op): op is TransitionPlanOperation => op.segment === "seg-a" && op.kind === "transition")
    .map((op) => op.transition.id);
  const segBMoves = standardPlan.operations
    .filter((op): op is TransitionPlanOperation => op.segment === "seg-b" && op.kind === "transition")
    .map((op) => op.transition.id);
  assert.ok(segAMoves.includes(`${reuseBase}choose-standard`) && !segAMoves.includes(`${reuseBase}choose-express`));
  assert.ok(segBMoves.includes(`${reuseBase}choose-express`) && !segBMoves.includes(`${reuseBase}choose-standard`));

  // Preflight rejects unknown options and conflicting matched premises.
  const badOption = await writeSuite("bad-opt", { executionChoices: [] }, {
    one: { journeys: [{ id: "c", source: reuseDoc, select: `${reuseBase}checkout`, executor: "web" }], inputModes: [{ id: "kb", journeys: { c: "keyboard" } }] }
  });
  await assert.rejects(validateSuite(badOption), /Unknown option executionChoices/);

  const conflictSuite = await writeSuite("conflict", {
    conditionAssumptions: [
      { test: "one", conditions: { [`${reuseBase}express`]: true } },
      { test: "one", segment: "c", conditions: { [`${reuseBase}express`]: false } }
    ]
  }, {
    one: { journeys: [{ id: "c", source: reuseDoc, select: `${reuseBase}checkout`, executor: "web" }], inputModes: [{ id: "kb", journeys: { c: "keyboard" } }] }
  });
  await assert.rejects(validateSuite(conflictSuite), /conflicting boolean assumptions/);

  // Existing mock model plugin ignores optional testId/segment in ModelCompileRequest.
  const mockModelPath = fileURLToPath(new URL("./fixtures/model.mjs", import.meta.url));
  const mockData = join(dir, "mock-model.json");
  await writeFile(mockData, JSON.stringify({ journeys: ["j1"] }));
  const mockConfig = join(dir, "mock.yaml");
  await writeFile(mockConfig, stringify({
    kind: "suite",
    outputDir: join(dir, "out-mock"),
    model: { use: mockModelPath },
    modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
    executors: { web: { use: executorFixture, options: { name: "web", log: "events.jsonl" } } },
    tests: { t: { journeys: [{ id: "seg", source: mockData, select: "j1", executor: "web" }], inputModes: [{ id: "kb", journeys: { seg: "keyboard" } }] } }
  }));
  assert.deepEqual((await validateSuite(mockConfig)).tests, ["t"]);
});

test("composed Scenario setup + structural extension item share application state without context transfer, separate opposite outcomes from focus checks, and enforce missing check verdicts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-ujg-composed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const ujgExtEntry = import.meta.resolve("@journey-mesh/model-ujg/extension");
  const pluginEntry = import.meta.resolve("@journey-mesh/plugin");
  const loginSource = await copyWithoutMaterializations(executable("example-05.yamlld"), dir);
  const guardedDialogSource = join(dir, "guarded-dialog.yamlld");
  const dialogYaml = await (await import("node:fs/promises")).readFile(executable("dialog.yamlld"), "utf8");
  const guardedDialogDoc = stripMaterializationsFromDocument((await import("../../model-ujg/src/text.js")).readUjgText(dialogYaml) as Record<string, unknown> & { nodes: Record<string, unknown>[] });
  guardedDialogDoc["@context"] = [...(guardedDialogDoc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const dialogJourney = guardedDialogDoc.nodes.find((n) => n.id === "urn:journey:dialog")!;
  (dialogJourney.exits as Record<string, unknown>[]).push({ id: "urn:exit:cancelled", type: "JourneyExit" });
  dialogJourney.transitions = [
    { id: "urn:t:close", type: "Transition", from: "urn:state:dialog", to: "urn:exit:dialog-closed", command: "urn:command:close", condition: "urn:cond:confirm" },
    { id: "urn:t:cancel", type: "Transition", from: "urn:state:dialog", to: "urn:exit:cancelled", command: "urn:command:close", condition: "urn:cond:cancel" }
  ];
  guardedDialogDoc.nodes.push(
    { id: "urn:cond:confirm", type: "Condition" },
    { id: "urn:cond:cancel", type: "Condition" },
    { id: "urn:set:dlg", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:close", "urn:t:cancel"] }
  );
  await writeFile(guardedDialogSource, stringify(guardedDialogDoc));

  // Minimal structural extension choosing the guarded close route without any Condition assumptions.
  const extPlugin = join(dir, "guarded-ext.mjs");
  await writeFile(extPlugin, `
import { defineModelExtensionPlugin, noOptions } from ${JSON.stringify(pluginEntry)};
import { candidateRef, ujgModelExtension } from ${JSON.stringify(ujgExtEntry)};
export const journeyMeshPlugin = defineModelExtensionPlugin({
  kind: "model-extension",
  extensionContract: ujgModelExtension,
  parse: noOptions,
  create: () => ({
    resolvers: {
      "guarded-return": Object.freeze({
        name: "guarded-return",
        resolve({ kernel }) {
          const session = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
          const open = { entry: "urn:entry:app", session };
          let cfg = kernel.open(open);
          const inv = kernel.permittedMoves(cfg).find((c) => c.edge === "urn:inv:open-share");
          cfg = kernel.apply(cfg, inv);
          const close = kernel.permittedMoves(cfg).find((c) => c.edge === "urn:t:close");
          return [{ name: "guarded-return", steps: [{ open }, { move: candidateRef(inv), session }, { move: candidateRef(close), session }] }];
        }
      })
    }
  })
});
`);

  // Stateful simulated application: tracks shared session state across composed items.
  const execPlugin = await writeSimulatedExecutor(dir, "stateful-sim", `
function createApp(settings) {
  let loggedIn = false;
  let visible = new Set();
  return {
    describe: () => "loggedIn=" + loggedIn,
    shows: (id) => visible.has(id),
    open(binding) {
      if (binding === "login.page") visible = new Set(["${loginBase}credentials"]);
      if (binding === "site.dialog-page") visible = loggedIn ? new Set(["urn:state:page"]) : new Set();
    },
    perform(operation) {
      if (operation.transition.id === "${loginBase}accept-credentials") {
        loggedIn = true;
        visible = settings.wrongLoginOutcome ? new Set(["${loginBase}login-error"]) : new Set(["${loginBase}authenticated"]);
      } else if (operation.transition.id === "urn:inv:open-share") {
        visible = new Set(["urn:state:dialog"]);
      } else if (operation.transition.id === "urn:t:close") {
        visible = settings.wrongCloseOutcome ? new Set(["urn:state:other-page"]) : new Set(["urn:state:page"]);
      }
    }
  };
}
`);
  const obsPlugin = await writeSimulatedCheckObserver(dir);

  const makeSuite = async (name: string, options: { execOpts?: Record<string, unknown>; obsOpts?: Record<string, unknown>; assumptions?: unknown[] }) => {
    const path = join(dir, `${name}.yaml`);
    await writeFile(path, stringify({
      kind: "suite",
      outputDir: join(dir, `out-${name}`),
      model: {
        use: ujgModelPlugin,
        options: options.assumptions ? { conditionAssumptions: options.assumptions } : {},
        extensions: [{ id: "focus", use: focusExtension }, { id: "ext", use: extPlugin }]
      },
      modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
      executors: {
        web: {
          use: execPlugin,
          options: options.execOpts ?? {},
          observers: [{ use: obsPlugin, options: options.obsOpts ?? {} }]
        }
      },
      tests: {
        composed: {
          materialisation: "generated/composed.ujg.yamlld",
          journeys: [
            { id: "login", source: loginSource, select: `${loginBase}successful-login`, executor: "web" },
            { id: "inspect", source: guardedDialogSource, select: "urn:journey:app", resolver: { use: "ext/guarded-return" }, checks: ["focus/restore"], executor: "web" }
          ],
          inputModes: [{ id: "kb", journeys: { login: "keyboard", inspect: "keyboard" } }]
        }
      }
    }));
    return path;
  };

  // 1. Scoped assumption on Item 1 (login) only -> materialise once, then Item 1 sets loggedIn=true, Item 2 runs without assumptions and passes check.
  const okSuite = await makeSuite("composed-ok", {
    assumptions: [{ test: "composed", segment: "login", conditions: { [`${loginBase}valid-credentials`]: true } }]
  });
  const matComposed = await materialiseSuite(okSuite);
  assert.equal(matComposed.tests[0]!.kind, "materialised", JSON.stringify(matComposed));
  const okRun = await runSuite(okSuite);
  assert.equal(okRun.ok, true, JSON.stringify(okRun.tests[0]));

  // 2. Unscoped assumption matching extension Item 2 fails preflight clearly.
  await assert.rejects(
    validateSuite(await makeSuite("composed-bad-match", {
      assumptions: [{ test: "composed", conditions: { [`${loginBase}valid-credentials`]: true } }]
    })),
    /Condition assumptions matched journey item inspect using non-Scenario resolver ext\/guarded-return/
  );

  // 3. Opposite guarded outcome on Item 2 fails as expected observation failure, NOT a focus-restore check failure.
  const wrongOutcome = await runSuite(await makeSuite("composed-wrong-outcome", {
    execOpts: { wrongCloseOutcome: true },
    assumptions: [{ test: "composed", segment: "login", conditions: { [`${loginBase}valid-credentials`]: true } }]
  }));
  assert.equal(wrongOutcome.ok, false);
  assert.equal(wrongOutcome.tests[0]!.result.ok, false, "opposite guarded outcome fails path observation");
  assert.deepEqual(wrongOutcome.tests[0]!.observers[0]!.checks, [], "no focus check verdict emitted when return state was never observed");

  // 4. Missing check result blocks a passing verdict even when all path observations pass.
  const missingCheck = await runSuite(await makeSuite("composed-missing-check", {
    obsOpts: { omit: true },
    assumptions: [{ test: "composed", segment: "login", conditions: { [`${loginBase}valid-credentials`]: true } }]
  }));
  assert.equal(missingCheck.tests[0]!.result.ok, true, "all observations passed");
  assert.equal(missingCheck.ok, false, "missing applicable check result must block a passing verdict");
});

// Outcomes follow the activated Command's Surface and the application's own state, never the plan's transition or
// target: each view offers its own controls, a dialog covers the screen it was opened over, and closing it shows that
// screen again. The page is shown only once logged in, and a reopening keeps the login.
const dialogsApp = `
function createApp(settings = {}) {
  let loggedIn = Boolean(settings.preLoggedIn);
  let screen;
  let dialog;
  const states = {
    credentials: "${loginBase}credentials", authenticated: "${loginBase}authenticated", "login-error": "${loginBase}login-error",
    page: "urn:state:page", details: "urn:state:details", share: "urn:state:share", "share-advanced": "urn:state:share-advanced", settings: "urn:state:settings"
  };
  const close = () => { dialog = undefined; };
  const controls = {
    credentials: { "${loginBase}submit-credentials-surface": () => { loggedIn = true; screen = "authenticated"; } },
    page: { "urn:surface:command-share": () => { dialog = "share"; }, "urn:surface:command-details": () => { screen = "details"; } },
    details: { "urn:surface:command-settings": () => { dialog = "settings"; } },
    share: { "urn:surface:command-close": close, "urn:surface:command-save": close, "urn:surface:command-advanced": () => { dialog = "share-advanced"; } },
    "share-advanced": { "urn:surface:command-back": () => { dialog = "share"; }, "urn:surface:command-discard": close },
    settings: { "urn:surface:command-done": close }
  };
  return {
    describe: () => "loggedIn=" + loggedIn + ", view=" + (dialog ?? screen),
    shows: (id) => states[dialog ?? screen] === id,
    open(binding) {
      dialog = undefined;
      if (binding === "login.page") screen = "credentials";
      if (binding === "site.dialogs-page") screen = loggedIn ? "page" : undefined;
    },
    perform(operation) {
      const view = dialog ?? screen;
      const surfaceId = operation.observation?.surface.id;
      const control = controls[view]?.[surfaceId];
      if (!control) throw new Error(surfaceId + " is not a control of " + view);
      control();
    }
  };
}
`;

test("composed login Scenario + focus/invocations: every invocation return runs after login with its focus check; without login the first page fails", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-ujg-invocations-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const loginSource = await copyWithoutMaterializations(executable("example-05.yamlld"), dir);
  const dialogsSource = await copyWithoutMaterializations(executable("dialogs.yamlld"), dir);
  const app = await writeSimulatedExecutor(dir, "dialogs-app", dialogsApp);
  const observer = await writeSimulatedCheckObserver(dir);
  const login = { id: "login", source: loginSource, select: `${loginBase}successful-login`, executor: "web" };
  const inspect = { id: "inspect", source: dialogsSource, select: "urn:journey:app", resolver: { use: "focus/invocations" }, checks: ["focus/restore"], executor: "web" };
  const suite = async (name: string, journeys: readonly (typeof login | typeof inspect)[], materialisation: string, execOpts: Record<string, unknown> = {}) => {
    const path = join(dir, `${name}.yaml`);
    await writeFile(path, stringify({
      kind: "suite",
      outputDir: join(dir, `out-${name}`),
      model: {
        use: ujgModelPlugin,
        options: journeys.includes(login) ? { conditionAssumptions: [{ test: "dialogs", segment: "login", conditions: { [`${loginBase}valid-credentials`]: true } }] } : {},
        extensions: [{ id: "focus", use: focusExtension }]
      },
      modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
      executors: { web: { use: app, options: execOpts, observers: [{ use: observer }] } },
      tests: { dialogs: { materialisation, journeys, inputModes: [{ id: "kb", journeys: Object.fromEntries(journeys.map((item) => [item.id, "keyboard"])) }] } }
    }));
    return path;
  };

  const withLogin = await suite("with-login", [login, inspect], "generated/with-login.ujg.yamlld");
  assert.equal((await materialiseSuite(withLogin)).tests[0]!.kind, "materialised");
  const loggedIn = await runSuite(withLogin);
  assert.equal(loggedIn.ok, true, JSON.stringify(loggedIn.tests[0]));
  const checks = loggedIn.tests[0]!.observers[0]!.checks!;
  assert.equal(checks.length, 4);
  assert.ok(checks.every((check) => check.status === "passed"));

  // Prepare the inspect-only materialisation against an authenticated session, then test it against an unauthenticated session.
  const withoutLoginPrep = await suite("without-login-prep", [inspect], "generated/without-login.ujg.yamlld", { preLoggedIn: true });
  assert.equal((await materialiseSuite(withoutLoginPrep)).tests[0]!.kind, "materialised");
  const anonymous = await runSuite(await suite("without-login", [inspect], "generated/without-login.ujg.yamlld"));
  assert.equal(anonymous.ok, false);
  const [operations] = anonymous.tests[0]!.result.evidence.executions.map((execution) => execution.operations);
  assert.equal(operations!.length, 1);
  assert.equal(operations![0]!.source?.references?.graphNodeId, "urn:state:page");
  assert.equal(operations![0]!.outcome.kind, "failed");
  assert.match(anonymous.tests[0]!.result.executions[0]!.outcome.kind === "failed" ? anonymous.tests[0]!.result.executions[0]!.outcome.error.message : "", /State urn:state:page not shown \(loggedIn=false/);
  assert.deepEqual(anonymous.tests[0]!.observers[0]!.checks, []);
});

test("CompositeState AdjacentTransition with multiple active nested source-state keyboard materializations preserves modality ambiguity handling", async () => {
  const doc = parse(await readFile(executable("frame.yamlld"), "utf8")) as { "@context": string[]; nodes: Record<string, unknown>[] };
  doc["@context"].push("https://ujg.specs.openuji.org/ed/ns/operability.context.jsonld");
  const frame = doc.nodes.find((node) => node.id === "urn:j:frame")!;
  (frame.states as Record<string, unknown>[]).push({ id: "urn:s:next", type: "State" });
  frame.transitions = [{ id: "urn:adj:leave", type: "AdjacentTransition", from: "urn:s:page", to: "urn:s:next" }];
  doc.nodes.find((node) => node.id === "urn:step:page")!.subject = "urn:s:outer";
  doc.nodes.push(
    { id: "urn:s:outer", type: "CompositeState", label: "Outer", subjourneys: ["urn:j:frame"] },
    { id: "urn:s:next-surface", type: "Surface", graphNode: "urn:s:next" },
    { id: "urn:s:next-binding", type: "ObservationBinding", observeSurface: "urn:s:next-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:s:left-locator"] },
    ...["left", "right"].map((child) => ({
      id: `urn:mat:from-${child}`, type: "TransitionMaterialization", materializationTransition: "urn:adj:leave",
      materializationDirection: "ujgoperability:forward", materializationModality: "ujgobservability:keyboard",
      materializationSourceState: `urn:s:${child}`,
      materializationSteps: [{ id: `urn:step:${child}`, type: "MoveStep", stepMoveKind: "ujgoperability:nextStop" }]
    }))
  );
  const plan = await compileUjgJourneyPlan(doc as unknown as UjgDocument, withSelect([{ target: "urn:s:next" }]));
  const transition = plan.operations.find((op): op is TransitionPlanOperation => op.kind === "transition")!;
  assert.ok(transition.interaction.kind === "input");
  assert.deepEqual(transition.interaction.materializations.map((m) => m.id).sort(), ["urn:mat:from-left", "urn:mat:from-right"]);

  assert.throws(
    () => keyboardOnlyModalitySelector().selectInputModality!(transition, {} as never),
    /declares 2 TransitionMaterializations through observability:keyboard \(urn:mat:from-left, urn:mat:from-right\); only one canonical materialization may apply/
  );
});
