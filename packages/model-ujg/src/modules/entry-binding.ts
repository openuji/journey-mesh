// The EntryBinding domain: the application value that opens a JourneyEntry.
import type { Id, Labeled, Table } from "./core.js";

export type ModelEntryBinding = Labeled & Readonly<{ entry: Id; value: string }>;

export type EntryBindingModel = Readonly<{ entryBindings: Table<ModelEntryBinding> }>;
