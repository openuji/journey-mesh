// Checkpoints and evidence of replayed paths, compiled end to end: replay observes every current leaf at each stable
// configuration, never a removed scope, and keeps planned, omitted and not-reached work apart.
import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation, StatePlanOperation } from "@journey-mesh/execution-model";

import { compileUjgJourneyPlan, UjgCompileError, type UjgDocument } from "../src/index.js";
import { observable, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges, websiteSelect, withSelect, type Opening, type PathAction } from "./support/resolvers.js";

const headerDocument = withActor(observable(await readFixture(new URL("./fixtures/ed/semantics/header.yamlld", import.meta.url))), "urn:journey:site");
const scheduleDocument = withActor(observable(await readFixture(new URL("./fixtures/ed/semantics/schedule.yamlld", import.meta.url))), "urn:j:site");
const page: Opening = { entry: "urn:entry:page", session: tester };
const compile = (document: JsonDocument, open: Opening, edges: readonly PathAction[]) => compileUjgJourneyPlan(document as unknown as UjgDocument, followEdges(open, edges));
const refs = (operation: JourneyPlanOperation) => operation.source!.references!;
const states = (operations: readonly JourneyPlanOperation[]) => operations.filter((operation): operation is StatePlanOperation => operation.kind === "state");

/** Each checkpoint's observed States and each movement, in plan order. */
function kinds(plan: JourneyPlan): string[] {
  const out: string[] = [];
  for (const operation of plan.operations) {
    if (operation.kind !== "state") { out.push(String(refs(operation).graphNodeId)); continue; }
    const label = `observe ${refs(operation).checkpoint}`;
    if (out.at(-1)?.startsWith(label)) out[out.length - 1] += ` ${operation.state.id}`;
    else out.push(`${label} ${operation.state.id}`);
  }
  return out;
}

/** A frontend's visible States at each checkpoint; the first state operation it does not satisfy. */
function firstFailure(operations: readonly JourneyPlanOperation[], screens: readonly (readonly string[])[]): string | undefined {
  return states(operations).find((operation) => !screens[Number(refs(operation).checkpoint)].includes(operation.state.id))?.state.id;
}

test("a CompositionTransition observes its source and target by default, and retained siblings when explicitly requested", async () => {
  const minimal = await compile(headerDocument, page, ["urn:ct:open-category"]);
  assert.deepEqual(kinds(minimal), [
    "observe 0 urn:state:header",
    "urn:ct:open-category",
    "observe 1 urn:state:category"
  ]);
  assert.ok((minimal.source!.references!.unobserved as string[]).some((line) => line.includes("urn:state:footer")));

  const retained: readonly PathAction[] = [
    { observe: "urn:state:panel" }, { observe: "urn:state:footer" }, { observe: "urn:state:header" },
    "urn:ct:open-category",
    { observe: "urn:state:footer" }, { observe: "urn:state:header" }
  ];
  const plan = await compile(headerDocument, page, retained);
  assert.deepEqual(plan.operations.map((operation) => operation.kind === "state" ? operation.state.id : refs(operation).graphNodeId), [
    "urn:state:panel", "urn:state:footer", "urn:state:header",
    "urn:ct:open-category",
    "urn:state:category", "urn:state:footer", "urn:state:header"
  ]);
  assert.deepEqual((plan.source!.references!.unverifiedRetention as string[]).map((item) => item.split(" ")[0]), ["urn:journey:footer", "urn:journey:header"]);
  const move = plan.operations[3];
  assert.ok(move.kind === "transition");
  assert.deepEqual([move.transition.id, move.transition.from, move.transition.to, move.from.id, move.to.id], ["urn:ct:open-category", "urn:state:header", "urn:state:category", "urn:state:header", "urn:state:category"]);
  assert.equal(move.observation?.surface.id, "urn:command:open-category#surface");
  assert.equal(move.entry.id, "urn:entry:header");
  assert.equal(plan.operations[4].entry.id, "urn:entry:category");
  assert.equal(new Set(plan.operations.map((operation) => operation.id)).size, plan.operations.length);
  assert.deepEqual(await compile(headerDocument, page, retained), plan);
  assert.deepEqual(plan.source!.references!.notReached, ["urn:transition:tab"]);
});

test("explicit retention checkpoints fail a wrong body or a header that disappears, and pass the expected screens", async () => {
  const { operations } = await compile(headerDocument, page, [
    "urn:ct:open-category", { observe: "urn:state:footer" }, { observe: "urn:state:header" }
  ]);
  const before = ["urn:state:panel", "urn:state:footer", "urn:state:header"];
  const after = ["urn:state:category", "urn:state:footer", "urn:state:header"];
  assert.equal(firstFailure(operations, [before, after, after]), undefined);
  assert.equal(firstFailure(operations, [before, ["urn:state:panel", "urn:state:footer", "urn:state:header"], after]), "urn:state:category");
  assert.equal(firstFailure(operations, [before, ["urn:state:category", "urn:state:footer"], ["urn:state:category", "urn:state:footer"]]), "urn:state:header");
});

test("a removed subtree is never observed; the new nested scope is", async () => {
  const { operations } = await compile(headerDocument, page, ["urn:ct:open-detail"]);
  assert.deepEqual(states(operations).map((operation) => operation.state.id), ["urn:state:header", "urn:state:tab-1"]);
});

test("a missing required observation is explicit and names its place in the path", async () => {
  const document = structuredClone(headerDocument);
  document.nodes = document.nodes.filter((node) => node.id !== "urn:state:footer#binding");
  await assert.rejects(compile(document, page, [{ observe: "urn:state:footer" }, "urn:ct:open-category"]),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && /^unsupported-feature: occurrence o\d+, checkpoint 0: No state ObservationBinding found for surface urn:state:footer#surface$/.test(error.message));
});

test("an exit and its continuation are two movements with one stable checkpoint, and leave sibling work as evidence", async () => {
  const plan = await compile(scheduleDocument, { entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-leave" }, session: tester }, ["urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(kinds(plan), ["observe 0 urn:s:a-leave", "urn:t:a-leave", "urn:t:after-a", "observe 1 urn:s:done"]);
  const continuation = plan.operations[2];
  assert.ok(continuation.kind === "control-flow");
  assert.equal(continuation.entry.id, "urn:e:a-leave");
  assert.equal(refs(continuation).occurrenceId, refs(plan.operations[0]).occurrenceId);
  assert.ok(!plan.operations.some((operation) => refs(operation).graphNodeId === "urn:t:b1"));
  assert.ok((plan.source!.references!.scopeLeft as string[]).some((line) => /^path: urn:t:b1 at urn:j:b \(o\d+\) left by urn:t:after-a: its scope was left \(available\)$/.test(line)));
});

test("planned, excluded, unobserved and not reached work stay apart, and become string provenance", async () => {
  const plan = await compileUjgJourneyPlan(new URL("./fixtures/ed/executable/website.yamlld", import.meta.url), withSelect([
    websiteSelect[0], { observe: "urn:state:navigation" }, websiteSelect[1], { observe: "urn:state:navigation" }
  ]));
  const references = plan.source!.references!;
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId), ["urn:ct:open-category", "urn:t:submit"]);
  assert.equal("notSelected" in references, false);
  assert.deepEqual(references.endpoints, ["urn:step:submit-category-form: completed"]);
  assert.deepEqual(references.scopeLeft, []);
  assert.deepEqual(references.notReached, []);
  assert.equal((references.unverifiedRetention as string[]).length, 2);
  assert.ok(Object.values(references).every((value) => typeof value === "string" || (Array.isArray(value) && value.every((item) => typeof item === "string"))));
});
