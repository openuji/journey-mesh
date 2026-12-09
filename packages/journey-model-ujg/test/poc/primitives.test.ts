// Scalability of the primitives: a new internal producer composed of an existing primitive gets every lifecycle
// consequence from the unchanged closure, and nested propagation needs no shared change. Calculations only: nothing
// here applies a nested invocation. Also the primitives' own Graph authorization of misdirected intents.
import assert from "node:assert/strict";
import { before, it } from "node:test";

import type { Candidate } from "../../src/semantics/candidates.js";
import type { Configuration } from "../../src/semantics/configuration.js";
import { candidateIn, judge, type Situation } from "./acceptance.js";
import { misdirected, misdirections } from "./faults.js";
import { primitivesWith } from "./implementations.js";
import { applyCalculation, calculate, type Calculation } from "./primitives/lifecycle.js";
import { producers, type Producer, type World } from "./primitives/movement.js";
import { invoked, loadModels, nested, sourceSide, xEdge, type Models } from "./scenarios.js";
import { occurrences } from "./suites.js";

let models: Models;
before(async () => { models = await loadModels(); });

const outcomes = (calculation: Calculation) => Object.fromEntries([...calculation.invocations].map(([id, outcome]) => [id, outcome.kind]));
const departed = (calculation: Calculation) => calculation.departed.map((root) => root.id);
const worldAt = (configuration: Configuration, candidate: Candidate): World => ({ model: models.stage9a, before: configuration, candidate });

it("a new internal producer composed of the depart primitive gets cancellation and the source departure unchanged", () => {
  // Not a UJG term: an internal intent that dismisses the invoked Journey to Home.
  const dismiss: Producer = ({ candidate }) => ({ kind: "depart", occurrence: candidate.source, entry: "urn:e:home" });
  const signOut = candidateIn({ model: models.stage9a, configuration: invoked, edge: "urn:out:sign-out", source: "o3" });
  const world = worldAt(invoked, { ...signOut, edge: xEdge, toEntry: "urn:e:home" });
  const calculation = calculate(world, dismiss(world));
  assert.deepEqual(departed(calculation), ["o3", "o1"]);
  assert.deepEqual(outcomes(calculation), { o3: "cancelled" });
  assert.deepEqual([...calculation.writes].sort(), ["o1", "o3"]);
  assert.deepEqual(occurrences(applyCalculation(invoked, calculation)), ["o5 urn:j:home urn:s:home o6"]);
});

it("nested propagation from the invoked side follows from the unchanged closure (spec 365)", () => {
  const signOut = candidateIn({ model: models.stage9a, configuration: nested, edge: "urn:out:sign-out", source: "o5" });
  const world = worldAt(nested, signOut);
  const calculation = calculate(world, producers["entry-transition"](world));
  assert.deepEqual(departed(calculation), ["o5", "o3", "o1"]);
  assert.deepEqual(outcomes(calculation), { o3: "cancelled", o5: "cancelled" });
});

it("source-side cancellation is recorded by the closure and refused by the binding (spec 367, 405)", () => {
  const situation: Situation = { model: models.invocation, configuration: sourceSide, edge: "urn:ct:replace-body", source: "o5" };
  const world: World = { model: models.invocation, before: sourceSide, candidate: candidateIn(situation) };
  const calculation = calculate(world, producers.composition(world));
  assert.deepEqual(outcomes(calculation), { o7: "sourceLeft", o9: "preserved" });
  assert.deepEqual(departed(calculation), []);
  assert.equal(judge(primitivesWith(), situation).support?.category, "writesSuspendedSource");
});

it("Graph authorization refuses every misdirected or missing intent before application", () => {
  assert.deepEqual(misdirections(models), Object.fromEntries(Object.keys(misdirected).map((name) => [name, "before application"])));
});
