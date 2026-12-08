// Editor's-draft UJG plans, compiled by the model plugin and run by the runner against a recording executor that
// simulates a frontend: each entry binding shows a set of States, each transition changes it, and an assertion fails
// on a State that is not shown.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { TransitionPlanOperation } from "@openuji/journey-execution-model";
import type { ModelCompileRequest } from "@openuji/journey-plugin";
import { runJourney, type JourneyExecutor, type RunResult } from "@openuji/journey-runner";
import { journeyMeshPlugin } from "../../journey-model-ujg/src/plugin.js";
import { journeyMeshPlugin as websiteExtension } from "./fixtures/ujg-website-extension.js";

type Frontend = Readonly<{ entries: Record<string, string[]>; transitions: Record<string, { remove?: string[]; add?: string[] }> }>;
type Event = { event: "open" | "state" | "transition" | "control-flow"; actor: string; id: string; binding?: string; materialization?: string };

const executable = (name: string) => fileURLToPath(new URL(`../../journey-model-ujg/test/fixtures/ed/executable/${name}`, import.meta.url));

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
  const inputModalityProfile = operation.activation.requiredInputModalityProfiles[0]!;
  const modality = inputModalityProfile.modalities[0]!;
  const materialization = (operation.materializations ?? []).find((item) => item.modality.id === modality.id);
  return { inputModeId: "keyboard", inputModalityProfile, modality, ...(materialization ? { materialization } : {}) };
}

async function runFixture(name: string, select: string, frontend: Frontend, request?: ModelCompileRequest) {
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: { test: await websiteExtension.create(undefined, {} as never) } });
  const plan = await compiler.compile(executable(name), select, request);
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
  const { run, events, opened } = await runFixture("frame.yamlld", "urn:scenario:page", { entries: { frame: ["urn:s:left", "urn:s:right"] }, transitions: {} });
  assert.deepEqual(outcome(run), ["passed"], JSON.stringify(run));
  assert.deepEqual(opened, ["urn:p:ann frame"]);
  assert.deepEqual(events.filter((event) => event.event === "state").map((event) => event.id), ["urn:s:left", "urn:s:right"]);
});

const header: Frontend = {
  entries: { "site.page": ["urn:state:overview", "urn:state:footer", "urn:state:header"] },
  transitions: { "urn:ct:open-category": { remove: ["urn:state:overview"], add: ["urn:state:category"] } }
};
const browse: ModelCompileRequest = { resolver: { use: "test/open-category" } };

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

test("the website with no configuration: one opening, Open Category from the retained Header, then Submit; the Header at every checkpoint", async () => {
  const { run, events, opened } = await runFixture("website.yamlld", "urn:scenario:website", website);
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
    const { run, events } = await runFixture("website.yamlld", "urn:scenario:website", { ...website, transitions: { ...website.transitions, ...transitions } });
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
  const { run, events, opened } = await runFixture("dialog.yamlld", "urn:scenario:share", dialog);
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
  const missingDialog = await runFixture("dialog.yamlld", "urn:scenario:share", { ...dialog, transitions: { ...dialog.transitions, "urn:inv:open-share": {} } });
  assert.deepEqual(outcome(missingDialog.run), ["failed"]);
  assert.equal(missingDialog.events.at(-1)!.id, "urn:state:dialog");
  const missingPageAfterClose = await runFixture("dialog.yamlld", "urn:scenario:share", { ...dialog, transitions: { ...dialog.transitions, "urn:t:close": { remove: ["urn:state:dialog"] } } });
  assert.deepEqual(outcome(missingPageAfterClose.run), ["failed"]);
  assert.equal(missingPageAfterClose.events.at(-1)!.id, "urn:state:page");
});
