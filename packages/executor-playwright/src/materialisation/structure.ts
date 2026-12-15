import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import type { IntendedStep, RecognizedMovement, RecognizedObject, RecognizedStop, RecognizedStructure, RecognizedSurface, RecognizedWidget } from "./policy.js";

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

/** How the way to an object ends: with its activation, or with the move that reaches it. */
export type Ending = "activation" | "move";

const menuItemRoles: ReadonlySet<string> = new Set(["menuitem", "menuitemcheckbox", "menuitemradio"]);

/**
 * Text is typed at the object it is entered into, and activating an item of a menu chooses it, which a movement that
 * invokes no Command only reaches, as between the items of a menu. Everything else is activated.
 */
export const endOf = ({ modality, target, command }: Pick<RecognizedMovement, "modality" | "target" | "command">): Ending =>
  modality === keyboardTextEntryInputModalityId || (!command && menuItemRoles.has(target.role)) ? "move" : "activation";

/** The moves to an object, and its activation unless the way ends at the move. The last move names the object; without moves the activation does. */
export function stepsTo(object: RecognizedObject, moveKindIds: readonly string[], ending: Ending): readonly IntendedStep[] {
  const moves = moveKindIds.map((moveKindId, index): IntendedStep => ({ kind: "move", moveKindId, ...(index === moveKindIds.length - 1 ? { to: object } : {}) }));
  if (ending === "move") return moves;
  return [...moves, { kind: "activation", ...(moves.length ? {} : { on: object }) }];
}
