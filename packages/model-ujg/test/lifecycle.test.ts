// Movement over every fixture document: the Graph grounds exactly the movement each candidate states, and performing it
// changes exactly what its calculation writes. The faults and outcomes one at a time are in `graph/`.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { type Configuration, invokingSource } from "../src/graph/configuration.js";
import { evaluate, perform } from "../src/graph/kernel.js";
import { calculate } from "../src/graph/lifecycle.js";
import type { GraphModel } from "../src/graph/model.js";
import { movementOf, selectionOf, unauthorized, type Movement } from "../src/graph/movement.js";
import { openConfiguration } from "../src/graph/scope.js";
import { modelOf } from "./support/documents.js";
import { readFixture } from "./support/observable.js";

const fixtures = new URL("./fixtures/ed/", import.meta.url);

/** Every fixture's Graph, and every way to open it. */
async function everyOpening() {
  const names = ["semantics/", "executable/"].map(async (folder) => (await readdir(new URL(folder, fixtures))).map((name) => `${folder}${name}`));
  return Promise.all((await Promise.all(names)).flat().filter((name) => name.endsWith(".yamlld")).map(async (name) => {
    const { graph } = await modelOf(await readFixture(new URL(name, fixtures)));
    const unowned = [...graph.vertices].filter(([, vertex]) => vertex.kind === "composite" && vertex.journey === undefined).map(([id]) => id);
    return { name, graph, entries: [...graph.entries.keys(), ...unowned] };
  }));
}

const performable = (graph: GraphModel, before: Configuration) => evaluate(graph, before).permitted.filter((item) => item.limit === undefined);

/** Every configuration within a few performed moves of any opening of any fixture. */
async function explored() {
  return (await everyOpening()).flatMap(({ name, graph, entries }) => {
    const levels = [entries.map((entry) => openConfiguration(graph, { entry }))];
    for (let depth = 1; depth < 4; depth++) {
      levels.push(levels.at(-1)!.flatMap((before) => performable(graph, before).map((item) => perform(evaluate(graph, before), item))));
    }
    return levels.flat().map((before) => ({ name, graph, before }));
  });
}
const configurations = await explored();

type Field = Movement extends infer M ? M extends Movement ? Exclude<keyof M, "kind"> : never : never;

/** Every value of the same sort as each field of a movement. */
const values = (graph: GraphModel, before: Configuration): Record<Field, readonly unknown[]> => ({
  occurrence: [...before.journeys.keys()],
  vertex: [...graph.vertices.keys()],
  exit: [...graph.vertices.keys()],
  entry: [...graph.entries.keys()],
  edge: [...graph.transitions.keys(), ...graph.entryTransitions.keys()],
  member: [undefined, { collection: "invalid", scope: [], key: "invalid" }],
  selection: [new Map(), ...[...graph.entries.keys()].map((entry) => selectionOf(graph, entry))]
});

/** Every movement that differs from `movement` in exactly one field. */
const variants = (movement: Movement, domain: Record<Field, readonly unknown[]>) => Object.entries(movement)
  .filter(([field]) => field !== "kind")
  .flatMap(([field, own]) => domain[field as Field].filter((value) => !isDeepStrictEqual(value, own)).map((value) => ({ ...movement, [field]: value }) as Movement));

test("the Graph grounds each candidate's movement and none that differs from it in one field", () => {
  let stated = 0;
  for (const { name, graph, before } of configurations) {
    const domain = values(graph, before);
    const { offered, offers } = evaluate(graph, before);
    assert.equal(offers.size, offered.length, `${name}: two candidates share an identity`);
    for (const candidate of offered) {
      const movement = movementOf(graph, candidate);
      if (!movement) continue;
      stated++;
      const situation = { model: graph, before, candidate };
      const where = `${name}: ${candidate.edge} at ${candidate.source}`;
      assert.equal(unauthorized(situation, movement), undefined, where);
      for (const variant of variants(movement, domain)) assert.ok(unauthorized(situation, variant), `${where}: ${variant.kind} ${JSON.stringify(variant)}`);
    }
  }
  assert.ok(stated > 0);
});

/** Journey occurrences of `before` that `after` no longer holds exactly as they were. */
const touched = (before: Configuration, after: Configuration) =>
  [...before.journeys].filter(([id, occurrence]) => !isDeepStrictEqual(after.journeys.get(id), occurrence)).map(([id]) => id);

test("application changes only what the calculation writes, and only a departure cancels, leaving the invocation and its source", () => {
  const performed = new Set<Movement["kind"]>();
  let cancellations = 0;
  for (const { name, graph, before } of configurations) {
    for (const candidate of performable(graph, before)) {
      const { movement, writes, cancelled } = calculate({ model: graph, before, candidate }, movementOf(graph, candidate));
      const after = perform(evaluate(graph, before), candidate);
      const where = `${name}: ${candidate.edge} at ${candidate.source}`;
      assert.deepEqual(touched(before, after).filter((id) => !writes.has(id)), [], where);
      for (const invoked of cancelled) {
        cancellations++;
        assert.deepEqual([movement!.kind, after.journeys.has(invoked.id), after.journeys.has(invokingSource(before, invoked)!.id)], ["depart", false, false], where);
      }
      performed.add(movement!.kind);
    }
  }
  // Not vacuous: the fixtures cancel an invocation and perform every primitive.
  assert.ok(cancellations > 0);
  const primitives = { enter: true, exit: true, select: true, suspend: true, depart: true } satisfies Record<Movement["kind"], true>;
  assert.deepEqual([...performed].sort(), Object.keys(primitives).sort());
});
