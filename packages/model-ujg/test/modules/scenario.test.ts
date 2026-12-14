// Scenario: the experience a selected Scenario expands to, with the Conditions each of its Steps is intended under.
import assert from "node:assert/strict";
import test from "node:test";

import { UjgCompileError } from "../../src/errors.js";
import { expandScenario, rootScenarios, selectScenario, type ModelStep, type ScenarioModel } from "../../src/modules/scenario.js";
import { graphOf } from "../support/graph.js";
import { byId } from "../support/records.js";

/** Each Scenario as its Steps in `previous` order: the subject and the Conditions of each. */
function scenariosOf(sources: Readonly<Record<string, Readonly<Record<string, readonly [subject: string, ...conditions: string[]]>>>>): ScenarioModel {
  const steps = Object.entries(sources).flatMap(([scenario, own]) => Object.entries(own).map(([id, [subject, ...conditions]]): ModelStep =>
    ({ id, scenario, subject, subjectKind: Object.hasOwn(sources, subject) ? "scenario" : "composite", conditions })));
  return { scenarios: byId(...Object.entries(sources).map(([id, own]) => ({ id, steps: Object.keys(own) }))), steps: byId(...steps) };
}
const checkout = scenariosOf({
  address: { "enter-address": ["address-form", "editable"], "confirm-address": ["address-form"] },
  checkout: { shipping: ["address", "to-ship", "any"], billing: ["address", "to-bill"], review: ["overview"] }
});
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

test("a Step over a Scenario becomes that Scenario's whole sequence, each time it is used", () => {
  assert.deepEqual(expandScenario(checkout, "checkout").map(({ scenarioPath, step, scenario, subject }) => [scenarioPath, step, scenario, subject]), [
    [["shipping", "enter-address"], "enter-address", "address", "address-form"], [["shipping", "confirm-address"], "confirm-address", "address", "address-form"],
    [["billing", "enter-address"], "enter-address", "address", "address-form"], [["billing", "confirm-address"], "confirm-address", "address", "address-form"],
    [["review"], "review", "checkout", "overview"]
  ]);
});

test("Conditions are inherited along the path that leads to a Step, never from the Step before it", () => {
  assert.deepEqual(expandScenario(checkout, "checkout").map(({ effectiveConditions }) => effectiveConditions), [["any", "editable", "to-ship"], ["any", "to-ship"], ["editable", "to-bill"], ["to-bill"], []]);
  assert.deepEqual(expandScenario(checkout, "address").map(({ effectiveConditions }) => effectiveConditions), [["editable"], []]);
});

test("Scenarios over one CompositeState keep their own Conditions, and a Step may return to an earlier subject", () => {
  const login = scenariosOf({ works: { in: ["login", "valid"] }, fails: { out: ["login", "invalid"], retry: ["help"], again: ["login"] } });
  assert.deepEqual(["works", "fails"].map((id) => expandScenario(login, id).map(({ subject, effectiveConditions }) => [subject, ...effectiveConditions])), [[["login", "valid"]], [["login", "invalid"], ["help"], ["login"]]]);
});

test("an expansion is immutable, and only of a Scenario", () => {
  const [first] = expandScenario(checkout, "checkout");
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first!.effectiveConditions) && Object.isFrozen(first!.scenarioPath));
  assert.throws(() => expandScenario(checkout, "shipping"), /Expected shipping to be Scenario/);
});

test("a Scenario is a root unless a Step uses it, wherever that Step is", () => {
  const nested = scenariosOf({ inner: { x: ["page"] }, middle: { y: ["inner"] }, outer: { z: ["middle"] }, alone: { w: ["page"] } });
  assert.deepEqual([rootScenarios(checkout), rootScenarios(nested), rootScenarios(scenariosOf({}))], [["checkout"], ["outer", "alone"], []]);
});

test("the selected Scenario is the named one, or the only one no Step uses", () => {
  const graph = graphOf({ app: { entries: { app: "start" }, states: { start: {} } } });
  assert.deepEqual([selectScenario({ graph, scenario: checkout }, undefined), selectScenario({ graph, scenario: checkout }, "address")], ["checkout", "address"]);
  unsupported(() => selectScenario({ graph, scenario: checkout }, "app"), /app is a Journey/);
  unsupported(() => selectScenario({ graph, scenario: checkout }, "review"), /review is not a Scenario/);
  unsupported(() => selectScenario({ graph, scenario: scenariosOf({ one: { x: ["page"] }, two: { y: ["page"] } }) }, undefined), /root Scenarios have no defined order/);
  unsupported(() => selectScenario({ graph, scenario: scenariosOf({}) }, undefined), /declares no Scenario/);
});
