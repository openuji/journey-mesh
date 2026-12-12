import type { GraphModel, Id, ModelEntryTransition } from "./model.js";
import { journeyOccurrence, type Configuration, type JourneyOccurrence } from "./configuration.js";

/** The direct sibling Journey occurrence that owns `entry`, in the source's own CompositeState occurrence. */
export function siblingFor(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, entry: Id): JourneyOccurrence | undefined {
  const owner = model.entries.get(entry)!.journey;
  const scope = source.parentScope === undefined ? undefined : configuration.composites.get(source.parentScope);
  return scope?.children.map((id) => journeyOccurrence(configuration, id)).find((child) => child.journey === owner && child.id !== source.id);
}

/** The EntryTransitions of one kind that the current State of `occurrence` offers. */
export function entryTransitionsAt(model: GraphModel, occurrence: JourneyOccurrence, kind: ModelEntryTransition["kind"]): readonly ModelEntryTransition[] {
  const vertex = model.vertices.get(occurrence.vertex);
  if (vertex?.kind !== "state") return [];
  return vertex.toEntryTransitions.map((id) => model.entryTransitions.get(id)!).filter((item) => item.kind === kind);
}
