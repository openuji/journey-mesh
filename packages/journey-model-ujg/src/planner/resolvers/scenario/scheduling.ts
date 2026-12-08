// Scheduling policies of the Scenario resolver: the order of work progression selected at independent occurrences.
// A schedule is one test realization: it claims no order is necessary, intended by the Graph or safe for every
// domain, takes no order from `subjourneys` or serialized nodes, and never drops selected work.
import { unsupported } from "../../../document.js";
import type { UjgModel } from "../../../model/model.js";
import type { Candidate } from "../../../semantics/candidates.js";
import { journeyOccurrence, journeyPath, type Configuration } from "../../../semantics/configuration.js";
import { conflicts, type Footprint } from "../../../semantics/footprint.js";
import { footprint } from "../../../semantics/kernel.js";
import type { TakenMove } from "./progression.js";

export type FootprintReader = (configuration: Configuration, candidate: Candidate) => Footprint;

export type Scheduling = (
  model: UjgModel,
  configuration: Configuration,
  selected: readonly Candidate[],
  history: readonly TakenMove[],
  footprintOf?: FootprintReader
) => Candidate | undefined;

/** Code-unit order, the same order `>` uses below: independent of the locale. */
const byKey = (left: Readonly<{ key: string }>, right: Readonly<{ key: string }>) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);

const describe = (configuration: Configuration, candidate: Candidate) => `${candidate.edge} at ${journeyOccurrence(configuration, candidate.source).journey} (${candidate.source})`;

/** Round-robin: the next selected movement after the occurrence that moved last, by Journey path. */
export const roundRobin: Scheduling = (model, configuration, selected, history, footprintOf = (current, candidate) => footprint(model, current, candidate)) => {
  assertNoConflict(configuration, selected, footprintOf);
  const previous = history.filter((move) => !move.required).at(-1);
  const last = previous ? journeyPath(previous.before, previous.candidate.source) : "";
  const ordered = selected.map((candidate) => ({ candidate, key: journeyPath(configuration, candidate.source) })).sort(byKey);
  return (ordered.find((item) => item.key > last) ?? ordered[0])?.candidate;
};

/** Selected movements that change each other's scope have no order this policy may choose. */
function assertNoConflict(configuration: Configuration, selected: readonly Candidate[], footprintOf: FootprintReader): void {
  const prints = selected.map((candidate) => footprintOf(configuration, candidate));
  for (let left = 0; left < selected.length; left++) {
    const right = prints.findIndex((print, index) => index > left && conflicts(prints[left], print));
    if (right >= 0) unsupported(`Unresolved schedule: ${describe(configuration, selected[left])} and ${describe(configuration, selected[right])} change each other's scope; a custom resolver can order them`);
  }
}
