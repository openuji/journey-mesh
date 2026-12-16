// What a resolution did, instruction by instruction. Resolving again over more information must do the same first, so
// the history of an earlier resolution is the evidence that a continuation is one: nothing is carried over but this.
import { canonicalJson } from "@journey-mesh/core";

import type { OccurrenceId } from "../graph/configuration.js";
import type { InvocationReturn } from "../graph/invocation.js";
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

const nodeOf = ({ instruction }: HistoryRecord) => instruction.kind === "state" ? instruction.vertex : instruction.transition;

/** A resolution, as the next one has to continue it: what it did, and where it stopped for information. */
export type Resolved = Readonly<{ history: ResolutionHistory; frontier?: ConcreteFrontier }>;

/** Why `next` does not continue `previous`, if it does not: it did something else first, or it needs what `previous` already needed. */
export function noContinuation(previous: Resolved, next: Resolved): string | undefined {
  const index = previous.history.findIndex((record, position) => !next.history[position] || canonicalJson(record) !== canonicalJson(next.history[position]));
  if (index >= 0) return `Resolution history diverged at instruction ${index + 1}, ${nodeOf(previous.history[index]!)}`;
  return previous.frontier && sameFrontier(previous.frontier, next.frontier) ? `No progress at ${describeFrontier(previous.frontier)}` : undefined;
}
