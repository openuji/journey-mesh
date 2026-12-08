// Explicit execution instructions: what the planner resolved, for lowering to turn into operations. The planner and
// lowering do not import each other; both use this vocabulary.
import type { Id } from "./model/model.js";

export type Instruction =
  | Readonly<{ kind: "state"; vertex: Id }>
  | Readonly<{ kind: "transition"; transition: Id }>
  /** A CompositionTransition performed from `source`, one of the States that list it. */
  | Readonly<{ kind: "composition"; transition: Id; source: Id }>
  /** An InvokingTransition performed from `source`, one of the States that list it. */
  | Readonly<{ kind: "invocation"; transition: Id; source: Id }>
  | Readonly<{ kind: "control-flow"; transition: Id; fromExit: Id; toEntry?: Id }>;
