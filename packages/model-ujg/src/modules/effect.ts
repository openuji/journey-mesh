// The Effect domain: what taking a transition produces and consumes.
import type { Id, Ids, Labeled, Table } from "./core.js";

export type ModelEffect = Labeled & Readonly<{ produced: Ids; consumed: Ids }>;

export type EffectModel = Readonly<{
  effects: Table<ModelEffect>;
  /** Every EffectResource, whichever domain specialises it. */
  effectResources: Table<Labeled>;
  /** The Effect each transition that declares one has. */
  transitionEffects: Table<Id>;
}>;
