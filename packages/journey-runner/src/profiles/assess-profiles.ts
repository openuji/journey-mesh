import { abortable } from "../deadlines.js";
import type { JourneyExecutionContext } from "../executors/contracts.js";
import { errorToJourneyRunError } from "../errors.js";
import { profileDescriptor } from "../observers/contracts.js";
import type { JourneyProfileAssessment } from "../results/contracts.js";

export type AssessedProfile = Readonly<{
  context: JourneyExecutionContext;
  assessment: JourneyProfileAssessment;
}>;

/** Evaluate all applicability callbacks before any execution or shared fixture starts. */
export async function assessProfiles(
  contexts: readonly JourneyExecutionContext[]
): Promise<readonly AssessedProfile[]> {
  const results: AssessedProfile[] = [];
  for (const context of contexts) {
    const assessment = await assessProfile(context);
    results.push(Object.freeze({ context, assessment }));
  }
  return Object.freeze(results);
}

async function assessProfile(context: JourneyExecutionContext): Promise<JourneyProfileAssessment> {
  const profile = Object.freeze(profileDescriptor(context.profile));
  try {
    for (const operation of context.plan.operations) {
      context.signal?.throwIfAborted();
      if (!context.profile.appliesTo) continue;
      const applies = await abortable(() => context.profile.appliesTo!(operation, context), context.signal);
      if (!applies) {
        return Object.freeze({
          kind: "not-applicable",
          profile,
          reason: `Profile ${profile.id} does not apply to touchpoint ${operation.touchpointId} (operation ${operation.id})`
        });
      }
    }
    return Object.freeze({ kind: "applicable", profile });
  } catch (error) {
    return Object.freeze({ kind: "failed", profile, error: Object.freeze(errorToJourneyRunError(error)) });
  }
}
