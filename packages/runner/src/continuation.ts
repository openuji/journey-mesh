import type { InputModalityDecision, ResolvedTransitionMaterialization, TransitionPlanOperation, pointAtMoveKindId } from "@journey-mesh/execution-model";
import { errorToJourneyRunError } from "./errors.js";
import { attemptOf } from "./executors/attempt.js";
import { fallbackDecisions } from "./input-modes/declared-decision.js";

/** Whether the journey could go on after a failed transition. The transition stays failed either way. */
export type Continuation =
  | Readonly<{ kind: "continued"; materializationId: string }>
  | Readonly<{ kind: "stopped"; reason: string; /** The failure of the last attempt. */ failure: unknown }>;

export type ContinuationAttempts = Readonly<{
  /** Rejects unless the source State holds again. Publishes no observation. */
  confirmSource(): Promise<void>;
  perform(decision: InputModalityDecision): Promise<void>;
}>;

const pointAt: typeof pointAtMoveKindId = "operability:pointAt";

/** A fallback needs a start the executor checks, or a first step that does not depend on where the user is. */
const establishesStart = ({ startLocator, steps }: ResolvedTransitionMaterialization): boolean =>
  startLocator !== undefined || steps[0]?.moveKind?.id === pointAt;

/**
 * Take a transition through the first of the decision's fallbacks that may run. One may run only after an
 * attempt that observed no change, with its source State confirmed again and its start established. The same
 * holds between two fallbacks. Modeled effects play no part: an unmodeled one is just as unsafe to repeat.
 */
export async function continueAfter(
  operation: TransitionPlanOperation, decision: InputModalityDecision, failure: unknown, attempts: ContinuationAttempts
): Promise<Continuation> {
  const passedOver: string[] = [];
  let last = failure;
  const stopped = (reason: string): Continuation => Object.freeze({ kind: "stopped", reason: [...passedOver, reason].join("; "), failure: last });
  for (const fallback of fallbackDecisions(operation, decision)) {
    const { id } = fallback.materialization;
    const attempt = attemptOf(last);
    if (attempt.kind === "uncertain") return stopped(`the application may have changed: ${attempt.reason}`);
    if (!establishesStart(fallback.materialization)) { passedOver.push(`${id} names no start that can be checked`); continue; }
    const unconfirmed = await rejection(attempts.confirmSource);
    if (unconfirmed) return stopped(`the source State was not confirmed again: ${unconfirmed.message}`);
    try {
      await attempts.perform(fallback);
      return Object.freeze({ kind: "continued", materializationId: id });
    } catch (error) {
      last = error;
      passedOver.push(`${id} failed: ${errorToJourneyRunError(error).message}`);
    }
  }
  return stopped("no other fallback is prepared");
}

const rejection = (work: () => Promise<void>) => work().then(() => undefined, errorToJourneyRunError);
