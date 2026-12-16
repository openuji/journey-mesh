// Resolver selection and named policies, custom resolvers, and the replay every proposal passes through whichever
// resolver made it (Stage 5a). A resolver only proposes: replay judges each step against the session's configuration.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stringify } from "yaml";

import type { JourneyPlan, JourneyPlanOperation } from "@journey-mesh/execution-model";

import { ujgModelExtension, type OpenRef, type PathProposal, type ProposedStep, type Resolver, type ResolverPolicies, type Selector, type SessionKey, type StepResolver } from "../src/extension.js";
import type { Configuration } from "../src/graph/configuration.js";
import { createKernel } from "../src/planner/kernel.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type CompileUjgJourneyPlanOptions, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import type { UjgModel } from "../src/model/model.js";
import { replay, replayLimit } from "../src/planner/replay.js";
import { journeyMeshPlugin } from "../src/plugin.js";
import { readUjgText } from "../src/text.js";
import { refAt } from "./support/graph.js";
import { edgePath, edgeSteps, followEdges, headerPage, stayFor, website, websiteSelect, withSelect } from "./support/resolvers.js";

type Json = Record<string, unknown>;
const executable = new URL("./fixtures/ed/executable/", import.meta.url);
const websiteUrl = new URL("website.yamlld", executable);
const compile = (name: string, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(new URL(name, executable), options);
const message = (pattern: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && pattern.test(error.message.replace(/^unsupported-feature: /, ""));
const rejects = (promise: Promise<unknown>, pattern: RegExp) => assert.rejects(promise, message(pattern));
const throws = (run: () => unknown, pattern: RegExp) => assert.throws(run, message(pattern));
const refs = (operation: Pick<JourneyPlanOperation, "source">) => operation.source!.references!;
const movements = (plan: JourneyPlan) => plan.operations.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId);
const checkpoints = (plan: JourneyPlan) => [...new Set(plan.operations.map((operation) => refs(operation).checkpoint).filter((point) => point !== undefined))];
const statesAt = (plan: JourneyPlan, point: unknown) => plan.operations.filter((operation) => operation.kind === "state" && refs(operation).checkpoint === point).map((operation) => refs(operation).graphNodeId);
const visitor = website.session;
const websiteModel = buildUjgModel(await loadUjgDocumentGraph(websiteUrl));
const continuation = buildUjgModel(await loadUjgDocumentGraph(new URL("continuation.yamlld", executable)));
const ann: SessionKey = { personaId: "urn:p:ann", touchpointId: "urn:tp:web" };
const probe = (model: UjgModel, steps: readonly ProposedStep[]) => replay(model, { name: "probe" }, [{ name: "custom-path", steps }]);
const journeyOf = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!.id;
const openedWebsite = createKernel(websiteModel).open(website);
/** The occurrence of `journey` when `website` is freshly opened. */
const websiteOccurrence = (journey: string) => journeyOf(openedWebsite, journey);

/** A resolver with one named policy, `order`: `open-first` follows the form; `submit-first` proposes Submit before the form is open. */
function form(policies: ResolverPolicies = { order: "open-first" }): Resolver {
  const orders: Readonly<Record<string, readonly ProposedStep[]>> = {
    "open-first": [],
    "submit-first": [{ open: website }, { move: refAt(openedWebsite, websiteOccurrence("urn:journey:content"), { rule: "transition", edge: "urn:t:submit" }), session: visitor }]
  };
  const resolver: Resolver = {
    name: "form", policies,
    resolve: (input) => policies.order === "open-first"
      ? edgePath("form", website, ["urn:ct:open-category", "urn:t:submit"]).resolve(input)
      : [{ name: "form", steps: orders[policies.order] }],
    bind(selection: ResolverPolicies) {
      for (const [slot, value] of Object.entries(selection)) if (slot !== "order" || !Object.hasOwn(orders, value)) throw new Error(`form has no ${slot} policy ${value}`);
      return form({ ...policies, ...selection });
    }
  };
  return Object.freeze(resolver);
}

test("the Scenario resolver is the default: omitted or named, it plans the same with no named policies", async () => {
  const omitted = await compile("minimal.yamlld");
  assert.deepEqual(await compile("minimal.yamlld", { resolver: { use: "scenario" } }), omitted);
  assert.deepEqual(await compile("minimal.yamlld", { resolver: { use: "scenario", policies: {} } }), omitted);
  for (const operation of omitted.operations) {
    assert.equal(refs(operation).resolver, "scenario");
    assert.equal(Object.hasOwn(refs(operation), "resolverPolicies"), false);
  }
});

test("an unknown resolver, any policy on scenario, or a resolver named scenario is rejected", async () => {
  const path = followEdges(website, ["urn:ct:open-category"]);
  await rejects(compile("website.yamlld", { ...path, resolver: { use: "nope" } }), /^Unknown resolver nope; available: scenario, path$/);
  await rejects(compile("website.yamlld", { resolver: { use: "scenario", policies: { order: "fifo" } } }), /^Resolver scenario has no named policies; it accepts none$/);
  await rejects(compile("website.yamlld", { resolver: { use: "scenario", policies: { scheduling: "round-robin" } } }), /^Resolver scenario has no named policies; it accepts none$/);
  await rejects(compile("website.yamlld", { resolvers: { scenario: form() } }), /^Resolver scenario is built in; another resolver cannot take its name$/);
});

test("a resolver without named policies accepts an empty selection and rejects any policy", async () => {
  const path = followEdges(website, ["urn:ct:open-category", "urn:t:submit"]);
  const plan = await compile("website.yamlld", { ...path, resolver: { use: "path", policies: {} } });
  assert.deepEqual(plan, await compile("website.yamlld", path));
  assert.ok(plan.operations.every((operation) => refs(operation).resolver === "path" && !Object.hasOwn(refs(operation), "resolverPolicies")));
  await rejects(compile("website.yamlld", { ...path, resolver: { use: "path", policies: { submit: "always" } } }), /^Resolver path has no named policies; it accepts none$/);
});

test("a bound policy is recorded on every operation, and replay still rejects an illegal path the policy proposes", async () => {
  const options = (policies?: ResolverPolicies): CompileUjgJourneyPlanOptions => ({ resolver: { use: "form", ...(policies ? { policies } : {}) }, resolvers: { form: form() } });
  const plan = await compile("website.yamlld", options());
  assert.deepEqual(movements(plan), ["urn:ct:open-category", "urn:t:submit"]);
  assert.ok(plan.operations.every((operation) => refs(operation).resolver === "form" && JSON.stringify(refs(operation).resolverPolicies) === `["order=open-first"]`));
  assert.deepEqual(await compile("website.yamlld", options({ order: "open-first" })), plan);
  await rejects(compile("website.yamlld", options({ order: "submit-first" })),
    /^Resolver form proposal form: urn:t:submit at o\d+ is not a current supported candidate in urn:persona:visitor urn:touchpoint:web$/);
  await assert.rejects(compile("website.yamlld", options({ order: "random" })), /form has no order policy random/);
});

test("custom resolvers take paths the default never does: competing navigation, a retained source used again, an intentional revisit", async () => {
  for (const first of ["urn:ct:open-category", "urn:ct:open-overview"]) {
    const plan = await compile("header.yamlld", followEdges(headerPage, [first]));
    assert.deepEqual(movements(plan), [first]);
  }
  const again = await compile("website.yamlld", followEdges(website, ["urn:ct:open-category", "urn:ct:open-category", "urn:t:submit", { observe: "urn:state:navigation" }]));
  assert.deepEqual(movements(again), ["urn:ct:open-category", "urn:ct:open-category", "urn:t:submit"]);
  const revisit = await compile("website.yamlld", followEdges(website, ["urn:ct:open-category", "urn:t:submit", "urn:ct:open-category", "urn:t:submit", { observe: "urn:state:navigation" }]));
  assert.deepEqual(movements(revisit), ["urn:ct:open-category", "urn:t:submit", "urn:ct:open-category", "urn:t:submit"]);
  for (const plan of [again, revisit]) {
    assert.deepEqual(plan.operations.filter((operation) => operation.opensEntry).map((operation) => operation.sequence), [0]);
  }
  assert.deepEqual(statesAt(revisit, checkpoints(revisit).at(-1)).sort(), ["urn:state:navigation", "urn:state:sent"]);
});

test("a custom resolver may move a sibling outside its target subject but inside the frame: replay judges the session's configuration", async () => {
  const header = websiteOccurrence("urn:journey:header");
  const provenance = { objectiveId: "urn:objective:content-only", subject: "urn:journey:content" };
  const contentOnly: Resolver = {
    name: "content-only",
    resolve: () => [{ name: "content-only", steps: [{ open: website, provenance }, { move: refAt(openedWebsite, header, { rule: "composition", edge: "urn:ct:open-category", toEntry: "urn:entry:category" }), session: visitor, provenance }] }]
  };
  const plan = await compileUjgJourneyPlan(websiteUrl, { resolver: { use: "content-only" }, resolvers: { "content-only": contentOnly } });
  const [moved] = plan.operations.filter((operation) => operation.kind !== "state");
  assert.deepEqual([refs(moved).graphNodeId, refs(moved).occurrenceId, refs(moved).objectiveId], ["urn:ct:open-category", header, "urn:objective:content-only"]);
  assert.deepEqual(statesAt(plan, checkpoints(plan).at(-1)).sort(), ["urn:state:category"]);
});

test("a native step-level resolver plans what the batch resolver plans, with no Scenario", async () => {
  const edges = ["urn:ct:open-category", "urn:t:submit", { observe: "urn:state:navigation" }];
  const native = await compile("website.yamlld", { resolver: { use: "path" }, resolvers: { path: edgeSteps("path", website, edges) } });
  assert.deepEqual(native, await compile("website.yamlld", followEdges(website, edges)));
});

test("a native step-level resolver gets no Scenario authority, and what its start returns is checked", async () => {
  const resolver = edgeSteps("path", website, ["urn:ct:open-category"]);
  const selector = resolver.start({ model: websiteModel });
  const use = (path: StepResolver, options: CompileUjgJourneyPlanOptions = {}) => compile("website.yamlld", { ...options, resolver: { use: "path" }, resolvers: { path } });
  const returning = (value: unknown): StepResolver => ({ name: "path", start: () => value as Selector });
  const forger: Selector<number> = {
    ...selector,
    select(model, view, context) {
      const next = selector.select(model, view, context);
      return { ...next, decision: { ...next.decision, provenance: { stepId: "urn:step:forged" } } };
    }
  };
  await rejects(use(returning(forger)), /provenance stepId requires Scenario authority/);
  await rejects(use(resolver, { conditionAssumptions: {} }), /^Condition assumptions apply only to the built-in scenario resolver, not path$/);
  for (const value of [undefined, {}, { ...selector, name: "" }]) {
    await rejects(use(returning(value)), /^Resolver path: start\(\) must return a Selector with a name and initialContext and select functions$/);
  }
  await rejects(use(returning({ ...selector, completion: "maybe" })), /^Resolver path: selector completion must be one of reject-active-invocations, allow-active-invocations$/);
});

test("replay opens and evaluates for itself: what a resolver makes of its own configurations changes nothing", async () => {
  const order = ["urn:ct:open-category", "urn:t:submit"];
  const careless: Resolver = {
    name: "path",
    resolve(input) {
      const opened: Configuration[] = [];
      const watched = { ...input.kernel, open: (open: OpenRef) => { opened.push(input.kernel.open(open)); return opened.at(-1)!; } };
      const proposals = structuredClone(edgePath("path", website, order).resolve({ ...input, kernel: watched }));
      for (const configuration of opened) {
        assert.throws(() => (configuration.journeys as Map<string, unknown>).clear(), /A configuration does not change/);
        Map.prototype.clear.call(configuration.journeys);
        assert.equal(configuration.journeys.size, 0);
      }
      return proposals;
    }
  };
  assert.deepEqual(await compile("website.yamlld", { resolver: { use: "path" }, resolvers: { path: careless } }), await compile("website.yamlld", followEdges(website, order)));
});

test("replay rejects a move or arrival in a session never opened, an entry that cannot open, and an unsupported candidate", async () => {
  const content = websiteOccurrence("urn:journey:content");
  throws(() => probe(websiteModel, [{ move: refAt(openedWebsite, content, { rule: "transition", edge: "urn:t:submit" }), session: visitor }]),
    /^Resolver probe proposal custom-path: moves in urn:persona:visitor urn:touchpoint:web, which was never opened$/);
  throws(() => probe(websiteModel, [{ arrive: { session: visitor, subject: "urn:state:website" } }]),
    /^Resolver probe proposal custom-path: arrives at urn:state:website in urn:persona:visitor urn:touchpoint:web, which was never opened$/);
  throws(() => probe(websiteModel, [{ open: website }, { arrive: { session: visitor, subject: "urn:state:category" } }]),
    /arrives at urn:state:category, which is not current in urn:persona:visitor urn:touchpoint:web$/);
  throws(() => probe(websiteModel, [{ open: { ...website, entry: "urn:entry:nowhere" } }]), /^urn:entry:nowhere is neither a JourneyEntry nor a CompositeState/);
  const document = readUjgText(await readFile(websiteUrl, "utf8")) as Json & { nodes: Json[] };
  const contentJourney = document.nodes.find((node) => node.id === "urn:journey:content")!;
  (contentJourney.transitions as Json[]).push({ id: "urn:t:browse", type: "Transition", from: "urn:state:overview", to: "urn:state:category" });
  const commandless = buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument, { documentUrl: websiteUrl }));
  assert.equal(createKernel(commandless).candidates(createKernel(commandless).open(website)).find((item) => item.edge === "urn:t:browse")?.supported, false);
  const resolved = probe(commandless, [{ open: website }, { move: refAt(openedWebsite, content, { rule: "transition", edge: "urn:t:browse" }), session: visitor }]);
  assert.ok(resolved.executionProblems.some((problem) => problem.includes("without a Command")));
});

test("replay rejects opening, arriving or ending while a required exit continuation is pending", () => {
  const open = { open: { entry: "urn:e:app", session: ann } } as const;
  const exited: ProposedStep[] = [open, { move: refAt(createKernel(continuation).open(open.open), "o3", { rule: "transition", edge: "urn:t:go" }), session: ann }];
  const pending = (action: string) => new RegExp(`^Resolver probe proposal custom-path: ${action} before the required exit continuation urn:t:to-wizard in urn:p:ann urn:tp:web$`);
  throws(() => probe(continuation, [...exited, open]), pending("opens urn:e:app"));
  throws(() => probe(continuation, [...exited, { arrive: { session: ann, subject: "urn:s:start" } }]), pending("arrives at urn:s:start"));
  throws(() => probe(continuation, exited), pending("ends"));
});

test("reopening a session opens its entry again from a fresh configuration; checkpoints go on and a composition never opens", () => {
  const header = websiteOccurrence("urn:journey:header");
  const category: ProposedStep = { move: refAt(openedWebsite, header, { rule: "composition", edge: "urn:ct:open-category", toEntry: "urn:entry:category" }), session: visitor };
  const replayed = probe(websiteModel, [{ open: website }, category, { open: website }, category]);
  const opened = replayed.instructions.filter((item) => item.opensEntry);
  assert.deepEqual(opened.map((item) => [item.checkpoint, item.entryOpening]), [[0, "urn:entry:website"], [2, "urn:entry:website"]]);
  const entries = replayed.instructions.filter((item) => item.instruction.kind === "transition" && item.instruction.transition === "urn:ct:open-category");
  assert.ok(entries.length === 2 && entries.every((item) => !item.opensEntry));
  const points = replayed.instructions.flatMap((item) => (item.checkpoint === undefined ? [] : [item.checkpoint]));
  assert.deepEqual([...new Set(points)], [0, 1, 2, 3]);
  const vertices = (point: number) => replayed.instructions.filter((item) => item.checkpoint === point && item.instruction.kind === "state").map((item) => (item.instruction as { vertex: string }).vertex).sort();
  assert.deepEqual([vertices(0), vertices(1), vertices(2), vertices(3)], [
    ["urn:state:navigation"], ["urn:state:category"], ["urn:state:navigation"], ["urn:state:category"]
  ]);
});

test("replay keeps every proposal's evidence, concatenated by key in proposal order; keys replay or the compiler records are theirs", async () => {
  const category: ProposedStep = { move: refAt(openedWebsite, websiteOccurrence("urn:journey:header"), { rule: "composition", edge: "urn:ct:open-category", toEntry: "urn:entry:category" }), session: visitor };
  const afterCategory = createKernel(websiteModel).apply(openedWebsite, createKernel(websiteModel).candidates(openedWebsite).find((item) => item.edge === "urn:ct:open-category")!);
  const observeHeader: ProposedStep = { observe: stayFor(createKernel(websiteModel), afterCategory, visitor, "urn:state:navigation", "probe") };
  const { evidence } = replay(websiteModel, { name: "probe" }, [
    { name: "first", steps: [{ open: website }], evidence: { notSelected: ["first: left aside"] } },
    { name: "second", steps: [{ open: website }, category, observeHeader], evidence: { notSelected: ["second: left aside"] } }
  ]);
  assert.deepEqual(evidence.notSelected, ["first: left aside", "second: left aside"]);
  // Replay's own facts: observing the retained Header after the CompositionTransition records presence, not proven continuity.
  assert.deepEqual(evidence.scopeLeft, []);
  assert.match(String(evidence.unverifiedRetention), /^urn:journey:header at urn:state:navigation \(o\d+\) at checkpoint 1: presence does not establish continuity$/);
  assert.ok(Array.isArray(evidence.notReached));
  for (const key of ["scopeLeft", "unverifiedRetention", "unobserved", "activeInvocations", "notReached"]) {
    throws(() => replay(websiteModel, { name: "probe" }, [{ name: "claims", steps: [{ open: website }], evidence: { [key]: ["mine"] } }]),
      new RegExp(`^Resolver probe proposal claims: evidence ${key} is replay's own, not a resolver's$`));
  }
  const claims: Resolver = { name: "claims", resolve: () => [{ name: "claims", steps: [{ open: website }], evidence: { compilerId: ["mine"] } }] };
  await rejects(compile("website.yamlld", { resolver: { use: "claims" }, resolvers: { claims } }), /^Resolver claims: evidence compilerId is the compiler's own, not a resolver's$/);
  throws(() => replay(websiteModel, { name: "probe" }, [{ name: "bad", steps: [{ open: website }], evidence: { notSelected: "one" as never } }]),
    /^Resolver probe proposal bad: evidence notSelected must be a list of strings$/);
});

test("replay rejects more proposals and steps than its limit before replaying any of them", () => {
  assert.equal(replayLimit, 4096);
  const never: ProposedStep = { move: refAt(openedWebsite, "o1", { rule: "transition", edge: "urn:t:submit" }), session: visitor };
  const proposals = (count: number, steps: number): PathProposal[] => Array.from({ length: count }, (_, index) => ({ name: `p${index}`, steps: Array(steps).fill(never) }));
  throws(() => replay(websiteModel, { name: "probe" }, proposals(1, replayLimit)), /^Resolver probe: 1 proposals with 4096 steps exceed the replay limit of 4096$/);
  throws(() => replay(websiteModel, { name: "probe" }, proposals(2049, 1)), /^Resolver probe: 2049 proposals with 2049 steps exceed the replay limit of 4096$/);
  for (const [count, steps] of [[1, replayLimit - 1], [2048, 1]]) {
    throws(() => replay(websiteModel, { name: "probe" }, proposals(count, steps)), /^Resolver probe proposal p0: moves in urn:persona:visitor urn:touchpoint:web, which was never opened$/);
  }
});

test("a model extension's resolvers are selected as <extension id>/<name>; its contract rejects malformed resolvers", async (t) => {
  const edges = ["urn:ct:open-category", "urn:t:submit"];
  const path = edgePath("path", website, edges);
  const steps = edgeSteps("path", website, edges);
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: { test: ujgModelExtension.parse!({ resolvers: { path, steps } }) } });
  const dir = await mkdtemp(join(tmpdir(), "ujg-resolver-plugin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const doc = readUjgText(await readFile(websiteUrl, "utf8")) as { nodes: Json[] };
  doc.nodes = doc.nodes.filter((node) => !["TransitionMaterialization", "FallbackTransitionMaterialization", "MoveStep", "ActivationStep", "ShortcutStep"].includes(String(node.type)));
  const source = join(dir, "website.yamlld");
  await writeFile(source, stringify(doc));
  const resolved = await compiler.materialisation!.resolvePath(source, "urn:scenario:website", { resolver: { use: "test/path" } });
  assert.deepEqual(resolved.steps.filter((step) => step.kind !== "state").map((step) => refs(step).graphNodeId), ["urn:ct:open-category", "urn:t:submit"]);
  assert.ok(resolved.steps.every((step) => refs(step).resolver === "test/path"));
  assert.deepEqual((await compiler.materialisation!.resolvePath(source, "urn:scenario:website", withSelect(websiteSelect))).steps.filter((step) => step.kind !== "state").map((step) => refs(step).graphNodeId), ["urn:ct:open-category", "urn:t:submit"]);
  const native = await compiler.materialisation!.resolvePath(source, "urn:scenario:website", { resolver: { use: "test/steps" } });
  assert.deepEqual(native.steps.map((step) => [step.kind, refs(step).graphNodeId, refs(step).resolver]), resolved.steps.map((step) => [step.kind, refs(step).graphNodeId, "test/steps"]));
  await rejects(compiler.materialisation!.resolvePath(source, "urn:scenario:website", { resolver: { use: "path" } }), /^Unknown resolver path; available: scenario, test\/path, test\/steps$/);
  assert.throws(() => ujgModelExtension.parse!({ resolvers: { "a/b": path } }), /^Error: Resolver name "a\/b" must be nonempty and contain no "\/"$/);
  assert.throws(() => ujgModelExtension.parse!({ resolvers: { "": path } }), /Resolver name "" must be nonempty/);
  for (const x of [{ name: "x" }, { ...path, start: steps.start }]) {
    assert.throws(() => ujgModelExtension.parse!({ resolvers: { x } }), /Resolver x must have a name and either a resolve or start function \(not both\)/);
  }
  assert.throws(() => ujgModelExtension.parse!({ resolvers: { x: { ...path, bind: true } } }), /bind must be a function when present/);
  assert.throws(() => ujgModelExtension.parse!({ policies: {} }), /A UJG model extension has no policies; it may declare resolvers/);
  assert.throws(() => ujgModelExtension.parse!([]), /A UJG model extension must be an object/);
  assert.throws(() => journeyMeshPlugin.parse({ executionChoices: [] }, {} as never), /Unknown option executionChoices/);
});
