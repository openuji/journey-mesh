// What a resolution did, instruction by instruction. Resolving again over more information must do the same first, so
// the history of an earlier resolution is the evidence that a continuation is one: nothing is carried over but this.
import { isDeepStrictEqual } from "node:util";

import type { OccurrenceId } from "../graph/configuration.js";
import type { InvocationReturn } from "../graph/invocation.js";
import { sameScope, type ConcretePosition, type ConcreteScope, type ScopePart } from "../graph/position.js";
import type { Instruction } from "../instruction.js";
import { describeFrontier, sameFrontier } from "./frontier.js";
import type { ConcreteFrontier } from "./resolver.js";

/** The semantic content of one replayed instruction: its Graph node and session, the stays it entered, kept and removed, and its checkpoint. */
export type HistoryRecord = Readonly<{
  session: string;
  instruction: Instruction;
  occurrence: OccurrenceId;
  /** For a movement: the occurrences it entered, retained and removed, and the invocation it returned from. */
  lifecycle?: Readonly<{ entered: readonly OccurrenceId[]; retained: readonly OccurrenceId[]; removed: readonly OccurrenceId[]; invocationReturn?: InvocationReturn }>;
  /** For an observation: its checkpoint, and whether it claims the stay of the previous one. */
  observed?: Readonly<{ checkpoint: number; continuity: "entered" | "retained" }>;
}>;

export type ResolutionHistory = readonly HistoryRecord[];

const stated = (value: object) => new Map(Object.entries(value).filter(([, item]) => item !== undefined));

type Arrival = Extract<ConcreteFrontier, { kind: "arrival" }>;
const isScope = (value: unknown): value is ConcreteScope => Array.isArray(value) && value.every((part) => typeof part === "object" && part !== null && "journey" in part);

/**
 * What a continuation may add to what it continues, which is only what the arrival that the resolution stopped at
 * established: the member of the stay that waited for it, and the member that each scope inside that stay lies in. The
 * keys of the members stated are kept, so that the whole of a continuation can be held to one.
 */
function gainsOf(arrival: Arrival | undefined) {
  const keys = new Set<string>();
  const waiting = (stay: Partial<ConcretePosition>) => arrival !== undefined && stay.vertex === arrival.vertex && isScope(stay.scope) && sameScope(stay.scope, arrival.scope);
  /** The part of a scope that is the arrival's own, where the scope lies inside the stay that waited: the member of that stay is in it. */
  const partGains = (part: ScopePart, next: ScopePart) => {
    const { member: held, ...rest } = part, { member: gained, ...others } = next;
    if (!isDeepStrictEqual(rest, others)) return false;
    if (held !== undefined || gained === undefined) return isDeepStrictEqual(held, gained);
    const ok = gained.collection === arrival!.collection && typeof gained.key === "string" && Object.keys(gained).length === 2;
    if (ok) keys.add(gained.key);
    return ok;
  };
  return {
    keys,
    stay(previous: object, member: unknown): boolean { return typeof member === "string" && waiting(previous) && (keys.add(member), true); },
    scope(previous: ConcreteScope, next: unknown): boolean {
      if (!isScope(next) || next.length !== previous.length) return false;
      const own = arrival && previous.length > arrival.scope.length && sameScope(previous.slice(0, arrival.scope.length), arrival.scope) ? arrival.scope.length - 1 : -1;
      return previous.every((part, index) => index === own ? partGains(part, next[index]!) : isDeepStrictEqual(part, next[index]));
    }
  };
}

/** `next` is `previous`, except for what the arrival `previous` stopped at established. */
function refines(previous: unknown, next: unknown, gains: ReturnType<typeof gainsOf>): boolean {
  if (previous === null || typeof previous !== "object" || next === null || typeof next !== "object") return previous === next;
  if (Array.isArray(previous) || Array.isArray(next)) return Array.isArray(previous) && Array.isArray(next) && previous.length === next.length && previous.every((item, index) => refines(item, next[index], gains));
  const [before, after] = [stated(previous), stated(next)];
  const kept = [...before].every(([key, item]) => after.has(key) && (key === "scope" && isScope(item) ? gains.scope(item, after.get(key)) : refines(item, after.get(key), gains)));
  return kept && [...after.keys()].every((key) => before.has(key) || (key === "member" && gains.stay(previous, after.get(key))));
}

const nodeOf = ({ instruction }: HistoryRecord) => instruction.kind === "state" ? instruction.vertex : instruction.transition;

/** A resolution, as the next one has to continue it: what it did, and where it stopped for information. */
export type Resolved = Readonly<{ history: ResolutionHistory; frontier?: ConcreteFrontier }>;

/** Why `next` does not continue `previous`, if it does not: it did something else first, or it needs what `previous` already needed. */
export function noContinuation(previous: Resolved, next: Resolved): string | undefined {
  const gains = gainsOf(previous.frontier?.kind === "arrival" ? previous.frontier : undefined);
  const index = previous.history.findIndex((record, position) => !next.history[position] || !refines(record, next.history[position], gains));
  if (index >= 0) return `Resolution history diverged at instruction ${index + 1}, ${nodeOf(previous.history[index]!)}`;
  if (gains.keys.size > 1) return `Resolution history gained more than one member where the arrival at ${describeFrontier(previous.frontier!)} establishes one: ${[...gains.keys].join(", ")}`;
  return previous.frontier && sameFrontier(previous.frontier, next.frontier) ? `No progress at ${describeFrontier(previous.frontier)}` : undefined;
}
