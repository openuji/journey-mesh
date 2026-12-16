// What a resolution did, instruction by instruction. Its digest identifies the resolution, so that one made again from
// the same recorded information can be held to it.
import type { OccurrenceId } from "../graph/configuration.js";
import type { InvocationReturn } from "../graph/invocation.js";
import type { Instruction } from "../instruction.js";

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
