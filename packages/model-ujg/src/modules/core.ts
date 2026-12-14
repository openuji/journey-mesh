// Core: what every node record has, whichever domain owns it. `label` is a term any node may declare.
export type Id = string;
export type Ids = readonly Id[];
export type Labeled = Readonly<{ id: Id; label?: string }>;
export type Extensible = Readonly<{ extensions?: Readonly<Record<string, unknown>> }>;
/** The records of a class by their IRI, or what a node declares by the node's IRI. */
export type Table<T> = ReadonlyMap<Id, T>;
