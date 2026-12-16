// Core: what every node record has, whichever domain owns it. `label` is a term any node may declare.
import { invalid } from "../errors.js";

export type Id = string;
export type Ids = readonly Id[];
export type Labeled = Readonly<{ id: Id; label?: string }>;
export type Extensible = Readonly<{ extensions?: Readonly<Record<string, unknown>> }>;
/** The records of a class by their IRI, or what a node declares by the node's IRI. */
export type Table<T> = ReadonlyMap<Id, T>;

/** A record from a model table, or an invalid-document error naming what was expected. */
export function required<T>(table: Table<T>, id: Id, what: string): T {
  const found = table.get(id);
  if (found === undefined) invalid(`Expected ${id} to be ${what}`);
  return found;
}
