// What the offline driver and the built-in selector exchange: one relationship per call, chosen from a read-only view of
// the verifier's state and an immutable cursor. Internal to journey-model-ujg.
import type { Configuration } from "../graph/configuration.js";
import type { ScenarioProjection } from "./authority.js";
import type { KernelView } from "./kernel.js";
import type { PathProposal, ProposedStep, SessionKey } from "./resolver.js";

/** A session's place, with the requirements its stays met when their members were established. */
export type SemanticSession = Readonly<{ key: SessionKey; configuration: Configuration; qualified?: ReadonlySet<string> }>;

/** The verifier's current sessions and any Scenario progress, and the kernel without `take()`: a selector applies nothing. */
export type SemanticView = Readonly<{ sessions: ReadonlyMap<string, SemanticSession>; kernel: KernelView; scenario?: ScenarioProjection }>;

/** How a selection ends: at a frontier, or complete, with the evidence the selector planned. */
export type Ending = Pick<PathProposal, "frontier" | "evidence">;

/** The next step, or the end of the selection. Callers adopt `context` only after the step is accepted. */
export type Selection<C> = Readonly<{ context: C; step: ProposedStep }> | Readonly<{ context: C; end: Ending }>;

export interface Selector<C = unknown> {
  readonly name: string;
  initialContext(): C;
  select(view: SemanticView, context: C): Selection<C>;
}
