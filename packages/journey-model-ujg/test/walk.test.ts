import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlanOperation, StatePlanOperation } from "@openuji/journey-execution-model";

import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/model/build.js";
import type { UjgModel } from "../src/model/model.js";
import { evidenceReferences, notReached } from "../src/planner/evidence.js";
import { schedule, type SchedulePolicy } from "../src/planner/schedule.js";
import { buildWalk, walkInstructions, whereOf, type Walk } from "../src/planner/walk.js";
import { emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { activateRoot, replaceVertex } from "../src/semantics/scope.js";
import { observable, readFixture, type JsonDocument } from "./support/observable.js";

const headerDocument = observable(await readFixture(new URL("./fixtures/ed/semantics/header.yamlld", import.meta.url)));
const load = async (document: JsonDocument) => buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument));
const header = await load(headerDocument);
const scheduleModel = await load(observable(await readFixture(new URL("./fixtures/ed/semantics/schedule.yamlld", import.meta.url))));
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;

function headerWalk(model: UjgModel, ...edges: string[]): Walk {
  const start = activateRoot(model, emptyConfiguration, "urn:entry:page").configuration;
  return buildWalk(model, start, schedule(model, start, occurrence(start, "urn:journey:header").id, { choices: edges.map((edge) => ({ edge })) }));
}

function lower(model: UjgModel, walk: Walk): JourneyPlanOperation[] {
  return walkInstructions(walk).map((item, sequence) => lowerStep(model, item.instruction, {
    sequence, actorId: "urn:persona", touchpointId: "urn:touchpoint", entry: item.entry, where: whereOf(item),
    references: { occurrenceId: item.occurrence, ...(item.checkpoint === undefined ? {} : { checkpoint: String(item.checkpoint) }) }
  }));
}

/** A frontend's visible States at each checkpoint; the first state operation it does not satisfy. */
function firstFailure(operations: readonly JourneyPlanOperation[], screens: readonly (readonly string[])[]): string | undefined {
  const states = operations.filter((operation): operation is StatePlanOperation => operation.kind === "state");
  return states.find((operation) => !screens[Number(operation.source!.references!.checkpoint)].includes(operation.state.id))?.state.id;
}

const kinds = (walk: Walk) => walk.steps.map((step) => step.kind === "move" ? step.move.candidate.edge : `observe ${step.checkpoint.observations.map((item) => item.vertex).join(" ")}`);

test("a CompositionTransition is checked before and after, with retained header and footer and the replaced body", () => {
  const walk = headerWalk(header, "urn:ct:open-category");
  assert.deepEqual(kinds(walk), [
    "observe urn:state:panel urn:state:footer urn:state:header",
    "urn:ct:open-category",
    "observe urn:state:category urn:state:footer urn:state:header"
  ]);
  const last = walk.steps.at(-1)!;
  assert.deepEqual(last.kind === "observe" && last.checkpoint.observations.map((item) => item.continuity), ["entered", "retained", "retained"]);
  const operations = lower(header, walk);
  const move = operations[3];
  assert.ok(move.kind === "transition");
  assert.deepEqual([move.transition.id, move.transition.from, move.transition.to, move.from.id, move.to.id], ["urn:ct:open-category", "urn:state:header", "urn:state:category", "urn:state:header", "urn:state:category"]);
  assert.equal(move.surface.id, "urn:command:open-category#surface");
  assert.equal(move.entry.id, "urn:entry:header");
  assert.equal(operations[4].entry.id, "urn:entry:category");
  assert.equal(new Set(operations.map((operation) => operation.id)).size, operations.length);
  assert.deepEqual(lower(header, headerWalk(header, "urn:ct:open-category")), operations);
});

test("the checkpoints fail a wrong body or a header that disappears, and pass the expected screens", () => {
  const operations = lower(header, headerWalk(header, "urn:ct:open-category"));
  const before = ["urn:state:panel", "urn:state:footer", "urn:state:header"];
  assert.equal(firstFailure(operations, [before, ["urn:state:category", "urn:state:footer", "urn:state:header"]]), undefined);
  assert.equal(firstFailure(operations, [before, ["urn:state:panel", "urn:state:footer", "urn:state:header"]]), "urn:state:category");
  assert.equal(firstFailure(operations, [before, ["urn:state:category", "urn:state:footer"]]), "urn:state:header");
});

test("a removed subtree is never observed; the new nested scope is", () => {
  const operations = lower(header, headerWalk(header, "urn:ct:open-detail"));
  const after = operations.slice(4).filter((operation): operation is StatePlanOperation => operation.kind === "state").map((operation) => operation.state.id);
  assert.deepEqual(after, ["urn:state:tab-1", "urn:state:footer", "urn:state:header"]);
});

test("a missing required observation is explicit and names its place in the walk", async () => {
  const document = structuredClone(headerDocument) as JsonDocument;
  document.nodes = document.nodes.filter((node) => node.id !== "urn:state:footer#binding");
  const model = await load(document);
  assert.throws(() => lower(model, headerWalk(model, "urn:ct:open-category")),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && /^unsupported-feature: occurrence o\d+, checkpoint 0: No state ObservationBinding found for surface urn:state:footer#surface$/.test(error.message));
});

test("an exit and its continuation are two movements with one stable checkpoint, and leave sibling work as evidence", () => {
  const { configuration, occurrence: site } = activateRoot(scheduleModel, emptyConfiguration, "urn:e:site");
  const start = replaceVertex(scheduleModel, configuration, site, { vertex: "urn:s:page", selection: new Map([["urn:j:a", "urn:e:a-leave"]]) });
  const policy: SchedulePolicy = { choices: [{ edge: "urn:t:a-leave" }] };
  const walk = buildWalk(scheduleModel, start, schedule(scheduleModel, start, site, policy));
  assert.deepEqual(kinds(walk), ["observe urn:s:a-leave urn:s:b0 urn:s:c0", "urn:t:a-leave", "urn:t:after-a", "observe urn:s:done"]);
  const instructions = walkInstructions(walk);
  assert.deepEqual(instructions[4], { instruction: { kind: "control-flow", transition: "urn:t:after-a", fromExit: "urn:x:a-done" }, occurrence: occurrence(start, "urn:j:a").id, entry: "urn:e:a-leave" });
  assert.ok(!instructions.some((item) => item.instruction.kind === "transition" && item.instruction.transition === "urn:t:b1"));
  assert.deepEqual(walk.evidence.omitted, [{ category: "scope-left", edge: "urn:t:b1", source: occurrence(start, "urn:j:b").id, journey: "urn:j:b", cause: "urn:t:after-a", reason: "its scope was left (available)" }]);
  const lowered = lower(scheduleModel, walk);
  assert.deepEqual(lowered.map((operation) => operation.kind), ["state", "state", "state", "transition", "control-flow", "state"]);
});

test("planned, not selected and not reached work stay apart, and become string provenance", () => {
  const walk = headerWalk(header, "urn:ct:open-category");
  assert.deepEqual(walk.evidence.planned, ["urn:ct:open-category"]);
  assert.deepEqual(walk.evidence.omitted.map((item) => `${item.category} ${item.edge}`), ["not-selected urn:ct:open-detail", "not-selected urn:ct:open-overview", "not-selected urn:ct:open-quietly"]);
  assert.equal(walk.evidence.unverified.length, 2);
  assert.deepEqual(notReached(header, walk.evidence.discovered), ["urn:transition:tab"]);
  const references = evidenceReferences(walk.evidence);
  assert.deepEqual(references.plannedEdges, ["urn:ct:open-category"]);
  assert.equal(references.schedulePolicy, "round-robin/v1");
  assert.equal(references.endpoint, "quiescent");
  assert.ok(Object.values(references).every((value) => typeof value === "string" || (Array.isArray(value) && value.every((item) => typeof item === "string"))));
  assert.match((references.notSelected as string[])[0], /^urn:ct:open-detail at urn:journey:header \(o\d+\): not selected by the policy \(available\)$/);
});
