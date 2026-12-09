import { abortable } from "../deadlines.js";
import type { JourneyExecutionContext } from "../executors/contracts.js";
import { errorToJourneyRunError } from "../errors.js";
import { inputModeDescriptor } from "../observers/contracts.js";
import type { JourneyInputModeAssessment } from "../results/contracts.js";

export type AssessedInputMode = Readonly<{
  context: JourneyExecutionContext;
  assessment: JourneyInputModeAssessment;
}>;

/** Evaluate all applicability callbacks before any execution or shared fixture starts. */
export async function assessInputModes(
  contexts: readonly JourneyExecutionContext[]
): Promise<readonly AssessedInputMode[]> {
  const results: AssessedInputMode[] = [];
  for (const context of contexts) {
    const assessment = await assessInputMode(context);
    results.push(Object.freeze({ context, assessment }));
  }
  return Object.freeze(results);
}

async function assessInputMode(context: JourneyExecutionContext): Promise<JourneyInputModeAssessment> {
  const inputMode = Object.freeze(inputModeDescriptor(context.inputMode));
  try {
    for (const operation of context.plan.operations) {
      context.signal?.throwIfAborted();
      if (!context.inputMode.appliesTo) continue;
      const applies = await abortable(() => context.inputMode.appliesTo!(operation, context), context.signal);
      if (!applies) {
        return Object.freeze({
          kind: "not-applicable",
          inputMode,
          reason: `Input mode ${inputMode.id} does not apply to touchpoint ${operation.touchpointId} (operation ${operation.id})`
        });
      }
    }
    return Object.freeze({ kind: "applicable", inputMode });
  } catch (error) {
    return Object.freeze({ kind: "failed", inputMode, error: Object.freeze(errorToJourneyRunError(error)) });
  }
}
