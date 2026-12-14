// The Operability domain: how a user performs a Graph transition through an input modality.
import type { Extensible, Id, Ids, Labeled, Table } from "./core.js";

/** A TransitionMaterialization with its steps in `previousStep` order. */
export type ModelMaterialization = Labeled & Extensible & Readonly<{
  transition: Id; modality: Id; steps: Ids; startLocator?: Id; sourceState?: Id; direction?: "operability:forward" | "operability:backward";
}>;
export type ModelMaterializationStep = Labeled & Extensible & Readonly<{ kind: "move" | "activation" | "shortcut"; previous?: Id; locator?: Id; moveKind?: Id }>;
export type ModelMoveKind = Labeled & Readonly<{ kind: "focus" | "move" }>;

export type OperabilityModel = Readonly<{
  materializations: Table<ModelMaterialization>;
  materializationSteps: Table<ModelMaterializationStep>;
  moveKinds: Table<ModelMoveKind>;
}>;
