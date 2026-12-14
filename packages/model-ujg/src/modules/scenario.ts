// The Scenario domain: ordered experiences of CompositeStates, and the Conditions they are intended under.
import type { Id, Ids, Labeled, Table } from "./core.js";

/** A Scenario with its Steps in `previous` order. */
export type ModelScenario = Labeled & Readonly<{ steps: Ids }>;
export type ModelStep = Labeled & Readonly<{ scenario: Id; subject: Id; subjectKind: "composite" | "scenario"; conditions: Ids }>;

export type ScenarioModel = Readonly<{
  scenarios: Table<ModelScenario>;
  steps: Table<ModelStep>;
}>;
