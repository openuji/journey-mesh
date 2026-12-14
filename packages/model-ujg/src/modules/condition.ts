// The Condition domain: named circumstances, and the transitions they guard.
import type { Id, Ids, Labeled, Table } from "./core.js";

export type ModelConditionSet = Labeled & Readonly<{ transitions: Ids }>;

export type ConditionModel = Readonly<{
  conditions: Table<Labeled>;
  conditionSets: Table<ModelConditionSet>;
  /** The Condition that guards each guarded transition. */
  guards: Table<Id>;
}>;
