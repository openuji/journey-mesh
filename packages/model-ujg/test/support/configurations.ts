// What kernel tests say about occurrence configurations: movement along permitted edges, stated shapes, departures, and
// invocation integrity verification of a result. Expected shapes are written out by each test, never derived from the
// calculation.
import assert from "node:assert/strict";

import { UjgCompileError } from "../../src/index.js";
import type { GraphCandidate } from "../../src/graph/candidates.js";
import { type Configuration, invokingSource } from "../../src/graph/configuration.js";
import { verifyInvocations } from "../../src/graph/invocation.js";
import { evaluate, footprintOf } from "../../src/graph/kernel.js";
import { movementOf, type Movement, type Situation } from "../../src/graph/movement.js";
import type { OpenRef } from "../../src/graph/scope.js";
import type { Candidate, SemanticKernel } from "../../src/planner/kernel.js";
import { resolveMove } from "../../src/planner/walk.js";
import type { UjgModel } from "../../src/model/model.js";

export function driving(kernel: SemanticKernel) {
  const offered = (configuration: Configuration, edge: string) => kernel.candidates(configuration).filter((item) => item.edge === edge);
  /** The one candidate of `edge` the configuration permits; a deferred sibling's is not it. */
  const permitted = (configuration: Configuration, edge: string): Candidate => {
    const found = kernel.permittedMoves(configuration).filter((item) => item.edge === edge);
    assert.equal(found.length, 1, `expected one permitted ${edge}`);
    return found[0]!;
  };
  const take = (configuration: Configuration, edge: string) => kernel.apply(configuration, permitted(configuration, edge));
  const reach = (open: OpenRef, ...edges: string[]) => edges.reduce(take, kernel.open(open));
  return { offered, permitted, take, reach };
}

/** The Journey occurrences of one definition, in the order they were allocated. */
export const occurrencesOf = (configuration: Configuration, journey: string) =>
  [...configuration.journeys.values()].filter((item) => item.journey === journey);
export const occurrenceOf = (configuration: Configuration, journey: string) => occurrencesOf(configuration, journey)[0]!;

export const shape = (configuration: Configuration) => [...configuration.journeys.values()]
  .map((item) => `${item.journey} ${item.vertex} ${item.status}${item.parentScope === undefined ? " root" : ""}${item.invokedFrom ? ` by ${item.invokedFrom.edge}` : ""}`)
  .sort();

export const composites = (configuration: Configuration) => [...configuration.composites.values()].map((item) => item.composite).sort();

export const assertNoDanglingOrigin = (configuration: Configuration, message?: string) =>
  assert.ok([...configuration.journeys.values()].every((item) => !item.invokedFrom || invokingSource(configuration, item)), message);

/** What a movement relies on and changes, as the Graph evaluates it. */
export const footprintOn = (model: UjgModel, configuration: Configuration, candidate: GraphCandidate) =>
  footprintOf(evaluate(model.graph, configuration), candidate);

/** `edge` leaves the whole of `before` for exactly `expected`: fresh identities, no return and nothing pending. */
export function departsWhole(model: UjgModel, kernel: SemanticKernel, before: Configuration, edge: string, expected: readonly string[]) {
  const candidate = driving(kernel).permitted(before, edge);
  assert.deepEqual([...footprintOn(model, before, candidate).writes].sort(), [...before.journeys.keys()].sort());
  const after = kernel.apply(before, candidate);
  assert.deepEqual([shape(after), composites(after), [...after.journeys.keys()].filter((id) => before.journeys.has(id))], [expected, [], []]);
  assert.equal(resolveMove(model, candidate, before, after).invocationReturn, undefined);
  assert.equal(kernel.completionBlocker(after), undefined);
}

/**
 * Every supported movement from `opens` up to `depth` movements deep, applied and expanded once per distinct shape, none
 * leaving a dangling origin.
 */
export function* movements(kernel: SemanticKernel, opens: readonly OpenRef[], depth = Infinity) {
  const queue = opens.map((open) => ({ configuration: kernel.open(open), taken: 0 }));
  const seen = new Set<string>();
  for (const { configuration: before, taken } of queue) {
    for (const candidate of taken < depth ? kernel.permittedMoves(before).filter((item) => item.supported) : []) {
      const after = kernel.apply(before, candidate);
      assertNoDanglingOrigin(after, candidate.edge);
      yield { before, candidate, after };
      const key = `${shape(after)} ${composites(after)}`;
      if (!seen.has(key)) queue.push({ configuration: after, taken: taken + 1 });
      seen.add(key);
    }
  }
}

/** Verification as application runs it, unless another movement is claimed for the candidate. */
export const verified = ({ model, before, candidate }: Situation, after: Configuration, movement = movementOf(model, candidate)!) =>
  verifyInvocations({ model, before, candidate }, movement, after);

export const rejected = (situation: Situation, corrupted: Configuration, breach: RegExp, movement?: Movement) =>
  assert.throws(() => verified(situation, corrupted, movement),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && breach.test(error.message));
