// Domain records written by hand, as the tables a typed model holds them in.
import type { Table } from "../../src/modules/core.js";

export const byId = <T extends Readonly<{ id: string }>>(...records: readonly T[]): Table<T> => new Map(records.map((record) => [record.id, record]));
