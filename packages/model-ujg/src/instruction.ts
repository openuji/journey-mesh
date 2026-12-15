// Explicit execution instructions: what the planner resolved, for lowering to turn into operations. The planner and
// lowering do not import each other; both use this vocabulary.
import { collectionOf, type GraphModel } from "./graph/model.js";
import type { Id } from "./modules/core.js";
import type { MaterializationQuery } from "./modules/operability.js";
import type { ConcretePosition, ScopedStay, ConcreteMember, ConcreteScope } from "./graph/position.js";

export type { ConcreteMember, ConcretePosition, ConcreteScope };

/** A transition as it was taken: the vertex it leaves and the vertex it enters, whatever its declaration says. */
type Taken = Readonly<{
  transition: Id; from: ScopedStay; to: ConcretePosition & Readonly<{ vertexOccurrence?: string }>;
  selectedEntry?: Id; arrivals?: readonly ConcreteMember[];
}>;

export type Instruction =
  | Readonly<{ kind: "state" }> & ScopedStay
  /** A movement the user performs, whichever Graph construct declares it, with where its input can start. */
  | Readonly<{ kind: "transition" }> & Taken & MaterializationQuery
  /** An exit continuation, which follows a reached JourneyExit without input. */
  | Readonly<{ kind: "control-flow"; fromExit: Id; toEntry?: Id }> & Taken;

/** A State observation at a collection that no member was identified for: it cannot say where it observes. */
export const awaitsMember = (graph: GraphModel, instruction: Instruction): boolean =>
  instruction.kind === "state" && instruction.member === undefined && collectionOf(graph, instruction.vertex) !== undefined;
