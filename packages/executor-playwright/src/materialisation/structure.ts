import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import type { IntendedStep, MaterialisedModality, RecognizedObject, RecognizedStop, RecognizedStructure, RecognizedSurface, RecognizedWidget } from "./policy.js";

/** Lookups on a recognized structure, and the steps moves stand for, shared by the policies and the provider. */

export const describeObject = ({ role, name }: Pick<RecognizedObject, "role" | "name">): string => name ? `${role} "${name}"` : `unnamed ${role}`;

/** The surface the user is on. */
export const activeSurface = ({ surfaces }: RecognizedStructure): RecognizedSurface => surfaces[surfaces.length - 1]!;

/** Every object of one stop; the container of a widget comes before its items. */
export function objectsOf(stop: RecognizedStop): readonly RecognizedObject[] {
  if (stop.kind === "object") return [stop.object];
  return [stop.container, ...(stop.kind === "widget" ? stop.items : stop.contents)];
}

export const findObject = (surface: RecognizedSurface, key: string): RecognizedObject | undefined =>
  surface.stops.flatMap(objectsOf).find((object) => object.key === key);

export const widgetsOf = ({ stops }: RecognizedSurface): readonly RecognizedWidget[] => stops.filter((stop) => stop.kind === "widget");

/** The widget and the surface around an object, innermost first. */
export function containersAround({ surfaces }: RecognizedStructure, key: string): readonly (RecognizedWidget | RecognizedSurface)[] {
  return surfaces.flatMap((surface) => {
    const stop = surface.stops.find((candidate) => objectsOf(candidate).some((object) => object.key === key));
    if (!stop) return [];
    return stop.kind === "widget" ? [stop, surface] : [surface];
  });
}

/** Every widget and surface that is open, by the key of its container. */
export const openContainers = ({ surfaces }: RecognizedStructure): ReadonlySet<string> =>
  new Set(surfaces.flatMap((surface) => [surface, ...widgetsOf(surface)]).map(({ container }) => container.key));

/** The moves to an object, and its activation unless text is typed there. The last move names the object; without moves the activation does. */
export function stepsTo(object: RecognizedObject, moveKindIds: readonly string[], modality: MaterialisedModality): readonly IntendedStep[] {
  const moves = moveKindIds.map((moveKindId, index): IntendedStep => ({ kind: "move", moveKindId, ...(index === moveKindIds.length - 1 ? { to: object } : {}) }));
  if (modality === keyboardTextEntryInputModalityId) return moves;
  return [...moves, { kind: "activation", ...(moves.length ? {} : { on: object }) }];
}
