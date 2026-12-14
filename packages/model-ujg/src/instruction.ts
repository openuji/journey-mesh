// Explicit execution instructions: what the planner resolved, for lowering to turn into operations. The planner and
// lowering do not import each other; both use this vocabulary.
import type { Id } from "./modules/core.js";
import type { ModelMaterialization } from "./modules/operability.js";

export type Instruction =
  | Readonly<{ kind: "state"; vertex: Id }>
  | Readonly<{ kind: "transition"; transition: Id; direction?: ModelMaterialization["direction"]; sourceStates?: readonly Id[] }>
  /** An entry transition (CompositionTransition, InvokingTransition, or OutgoingTransition) performed from `source` to `toEntry`. */
  | Readonly<{ kind: "entry-transition"; transition: Id; source: Id; toEntry: Id }>
  | Readonly<{ kind: "control-flow"; transition: Id; fromExit: Id; toEntry?: Id }>;
