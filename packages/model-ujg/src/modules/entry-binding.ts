// The EntryBinding domain: the application value that opens a JourneyEntry.
import type { Id, Labeled, Table } from "./core.js";

export type ModelEntryBinding = Labeled & Readonly<{ entry: Id; value: string }>;

export type EntryBindingModel = Readonly<{ entryBindings: Table<ModelEntryBinding> }>;

/** The EntryBindings that open a JourneyEntry. */
export const entryBindingsOf = (model: EntryBindingModel, entry: Id): readonly ModelEntryBinding[] =>
  [...model.entryBindings.values()].filter((binding) => binding.entry === entry);
