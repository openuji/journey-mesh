// Explicit execution instructions: what the planner resolved, for lowering to turn into operations. The planner and
// lowering do not import each other; both use this vocabulary.
import type { Id } from "./modules/core.js";
import type { MaterializationQuery } from "./modules/operability.js";
import type { ConcreteMember } from "./graph/concrete.js";

/** A transition as it was taken: the vertex it leaves and the vertex it enters, whatever its declaration says. */
type Taken = Readonly<{ transition: Id; from: Id; to: Id; concrete?: Readonly<{ sourceStay: string; source?: ConcreteMember; destination?: ConcreteMember; selectedEntry?: Id; arrivals?: readonly ConcreteMember[] }> }>;

export type Instruction =
  | Readonly<{ kind: "state"; vertex: Id; member?: ConcreteMember }>
  /** A movement the user performs, whichever Graph construct declares it, with where its input can start. */
  | Readonly<{ kind: "transition" }> & Taken & MaterializationQuery
  /** An exit continuation, which follows a reached JourneyExit without input. */
  | Readonly<{ kind: "control-flow"; fromExit: Id; toEntry?: Id }> & Taken;
