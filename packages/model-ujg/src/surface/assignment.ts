// The Persona and Touchpoint an experience is performed as, from the Touchpoints that name the Journeys along the
// actual occurrence ancestry. A Journey definition reused in several places is assigned per occurrence.
import { unsupported } from "../errors.js";
import type { Id } from "../modules/core.js";
import { ancestry, type Configuration, type OccurrenceId } from "../graph/configuration.js";
import type { SurfaceModel } from "./model.js";

export type Assignment = Readonly<{ personaId: Id; touchpointId: Id }>;

function pairsFor(surface: SurfaceModel, journey: Id): Assignment[] {
  return [...surface.touchpoints.values()].filter((touchpoint) => touchpoint.journeys.includes(journey)).flatMap((touchpoint) =>
    [...surface.personas.values()].filter((persona) => persona.touchpoints.includes(touchpoint.id)).map((persona) => ({ personaId: persona.id, touchpointId: touchpoint.id })));
}

/** The one assignment shared by the given occurrences and all their ancestors; none or several are unsupported. */
export function assignmentFor({ surface }: Readonly<{ surface: SurfaceModel }>, configuration: Configuration, occurrences: readonly OccurrenceId[], subject?: Id): Assignment {
  const journeys = [...new Set(occurrences.flatMap((id) => ancestry(configuration, id).map((item) => item.journey)))];
  const pairs = new Map(journeys.flatMap((journey) => pairsFor(surface, journey)).map((pair) => [`${pair.personaId} ${pair.touchpointId}`, pair]));
  const name = subject ?? configuration.journeys.get(occurrences[0])?.journey ?? occurrences[0];
  if (pairs.size === 0) unsupported(`No persona/touchpoint assignment for ${name}`);
  if (pairs.size > 1) unsupported(`Conflicting persona/touchpoint assignment for ${name}`);
  return Object.freeze([...pairs.values()][0]);
}
