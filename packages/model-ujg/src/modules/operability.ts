// The Operability domain: how a user performs a Graph transition through an input modality.
import type { Direction } from "../graph/edges.js";
import type { Extensible, Id, Ids, Labeled, Table } from "./core.js";

/** How Operability names the direction an AdjacentTransition is crossed in. */
export const operabilityDirection = { forward: "operability:forward", backward: "operability:backward" } as const satisfies Record<Direction, string>;

/** A TransitionMaterialization with its steps in `previousStep` order. */
export type ModelMaterialization = Labeled & Extensible & Readonly<{
  transition: Id; modality: Id; steps: Ids; startLocator?: Id; sourceLocator?: Id; destinationLocator?: Id; sourceState?: Id; direction?: (typeof operabilityDirection)[Direction];
}>;
export type ModelMaterializationStep = Labeled & Extensible & Readonly<{ kind: "move" | "activation" | "shortcut"; previous?: Id; locator?: Id; moveKind?: Id }>;
export type ModelMoveKind = Labeled & Readonly<{ kind: "focus" | "move" }>;

export type OperabilityModel = Readonly<{
  materializations: Table<ModelMaterialization>;
  /** Ways to go on after a TransitionMaterialization failed. */
  fallbacks: Table<ModelMaterialization>;
  materializationSteps: Table<ModelMaterializationStep>;
  moveKinds: Table<ModelMoveKind>;
}>;

/** How a transition is taken: the direction it is crossed in, if it has one, and the active States it is taken from. */
export type MaterializationQuery = Readonly<{ direction?: Direction; sourceStates: Ids }>;

/** The members the ends of a movement lie at or in, by the locators that find them. */
export type MaterializationEndpoints = Readonly<{ sourceLocator?: Id; destinationLocator?: Id }>;

/** The declared materializations that can perform `transition` as it is taken, between the members it is taken between. */
export function matchingMaterializations(
  declared: Table<ModelMaterialization>, transition: Id, { direction, sourceStates, sourceLocator, destinationLocator }: MaterializationQuery & MaterializationEndpoints
): readonly ModelMaterialization[] {
  const crossed = direction && operabilityDirection[direction];
  return [...declared.values()].filter((item) =>
    item.transition === transition && item.direction === crossed && (item.sourceState === undefined || sourceStates.includes(item.sourceState))
    && item.sourceLocator === sourceLocator && item.destinationLocator === destinationLocator);
}
