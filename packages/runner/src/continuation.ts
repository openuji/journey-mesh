import type { InputModalityDecision, ResolvedTransitionMaterialization, TransitionPlanOperation, pointAtMoveKindId } from "@journey-mesh/execution-model";
import { errorToJourneyRunError } from "./errors.js";
import { attemptOf } from "./executors/attempt.js";
import { fallbackDecisions } from "./input-modes/declared-decision.js";

/** Whether further interaction may follow a failed attempt. */
export type ContinuationAuthorization =
  | Readonly<{ kind: "authorized" }>
  | Readonly<{ kind: "refused"; reason: string }>;

/** Whether the journey could go on after a failed transition. The transition stays failed either way. */
export type Continuation =
  | Readonly<{ kind: "continued"; materializationId: string }>
  | Readonly<{ kind: "exhausted"; reason: string; /** The failure of the last attempt. */ failure: unknown }>
  | Readonly<{ kind: "refused"; reason: string; /** The failure of the last attempt. */ failure: unknown }>;

export type ContinuationAttempts = Readonly<{
  /** Rejects unless the source State holds again. Publishes no observation. */
  confirmSource(): Promise<void>;
  perform(decision: InputModalityDecision): Promise<void>;
}>;

const pointAt: typeof pointAtMoveKindId = "operability:pointAt";

/** A fallback needs a start the executor checks, or a first step that targets an object directly without depending on focus. */
const establishesStart = ({ startLocator, steps }: ResolvedTransitionMaterialization): boolean =>
  startLocator !== undefined || steps[0]?.moveKind?.id === pointAt
  || (steps[0]?.kind === "move" && steps[0]?.moveKind?.type === "move" && steps[0]?.locator !== undefined);

function uncertainReason(failure: unknown): string | undefined {
  const attempt = attemptOf(failure);
  return attempt.kind === "uncertain" ? `the application may have changed: ${attempt.reason}` : undefined;
}

/**
 * Authorize further interaction after a failed attempt: only after an attempt that observed no change,
 * with its source State confirmed again. Modeled effects play no part: an unmodeled one is just as unsafe to repeat.
 */
export async function authorizeContinuation(
  failure: unknown,
  confirmSource: () => Promise<void>
): Promise<ContinuationAuthorization> {
  const uncertain = uncertainReason(failure);
  if (uncertain) return Object.freeze({ kind: "refused", reason: uncertain });
  const unconfirmed = await rejection(confirmSource);
  if (unconfirmed) return Object.freeze({ kind: "refused", reason: `the source State was not confirmed again: ${unconfirmed.message}` });
  return Object.freeze({ kind: "authorized" });
}

/**
 * Take a transition through the first of the decision's fallbacks that may run. One may run only when
 * continuation is authorized and its start is established. The same holds between two fallbacks.
 */
export async function continueAfter(
  operation: TransitionPlanOperation, decision: InputModalityDecision, failure: unknown, attempts: ContinuationAttempts
): Promise<Continuation> {
  const passedOver: string[] = [];
  let last = failure;
  const finish = (kind: "exhausted" | "refused", reason: string): Continuation =>
    Object.freeze({ kind, reason: [...passedOver, reason].join("; "), failure: last });
  for (const fallback of fallbackDecisions(operation, decision)) {
    const { id } = fallback.materialization;
    const uncertain = uncertainReason(last);
    if (uncertain) return finish("refused", uncertain);
    if (!establishesStart(fallback.materialization)) { passedOver.push(`${id} names no start that can be checked`); continue; }
    const authorization = await authorizeContinuation(last, attempts.confirmSource);
    if (authorization.kind === "refused") return finish("refused", authorization.reason);
    try {
      await attempts.perform(fallback);
      return Object.freeze({ kind: "continued", materializationId: id });
    } catch (error) {
      last = error;
      passedOver.push(`${id} failed: ${errorToJourneyRunError(error).message}`);
    }
  }
  return finish("exhausted", "no other fallback is prepared");
}

const rejection = (work: () => Promise<void>) => work().then(() => undefined, errorToJourneyRunError);
