import { withTrustedPlaywrightAudit, type PlaywrightOperationObservation } from "@journey-mesh/executor-playwright/observation";
import { errorToJourneyRunError } from "@journey-mesh/runner";

import { createAxeJourneyItem } from "../journey/journey-item.js";
import { transitionAuditInapplicability } from "../journey/operation-metadata.js";
import { immutableSnapshot } from "@journey-mesh/core";
import type { AxeAuditRunner, AxeObserverOptions } from "../types.js";
import type { AxeAuditEvidence, AxeOperationEvidence } from "./evidence.js";
import { captureStateSourceScreenshot } from "./source-screenshot.js";

/** Collect runtime facts without classifying or storing report items. */
export async function collectAxeEvidence(
  observation: Exclude<PlaywrightOperationObservation, { stage: "transition-continued" }>,
  options: AxeObserverOptions,
  auditRunner: AxeAuditRunner
): Promise<AxeOperationEvidence> {
  const identity = {
    runId: observation.execution.runId,
    executionId: observation.execution.executionId,
    inputModeId: observation.execution.inputMode.id
  };
  const phaseId = operationPhaseId(observation.operation);
  if (phaseId && options.excludedPhaseIds?.includes(phaseId)) {
    return immutableSnapshot({
      ...identity,
      stage: observation.stage,
      operation: observation.operation,
      notApplicable: {
        phaseId,
        reason: `Phase ${phaseId} is excluded from accessibility capture.`
      }
    });
  }
  if (observation.stage === "control-flow-recorded") {
    return immutableSnapshot({ ...identity, stage: observation.stage, operation: observation.operation });
  }
  if (observation.stage === "transition-completed") {
    return immutableSnapshot({ ...identity, stage: observation.stage, operation: observation.operation });
  }
  if (!observation.locator) {
    const reason = transitionAuditInapplicability(observation.operation) ?? `Transition ${observation.operation.transition.id} declares no observable Surface to audit.`;
    return immutableSnapshot({ ...identity, stage: observation.stage, operation: observation.operation, notApplicable: { reason } });
  }

  const target = immutableSnapshot({
    ...identity,
    stage: observation.stage,
    operation: observation.operation,
    expectedMatchCount: observation.expectedMatchCount
  });
  const page = observation.page;
  const locator = observation.locator;
  const auditOptions = {
    strict: options.strict,
    tags: options.tags ? [...options.tags] : undefined,
    evidenceTimeoutMs: options.evidenceTimeoutMs
  };
  observation.signal?.throwIfAborted();
  const journeyItem = createAxeJourneyItem(identity.inputModeId, identity.executionId, target.operation);
  const screenshot = await captureStateSourceScreenshot(options, observation, journeyItem);
  observation.signal?.throwIfAborted();
  const audit = target.expectedMatchCount === 1
    ? await collectAudit(() => withTrustedPlaywrightAudit(page, locator, (page, resolvedLocator) => auditRunner({
      ...auditOptions,
      page,
      resolvedLocator,
      auditId: journeyItem.auditId,
      metadata: journeyItem.metadata
    })), observation.signal)
    : { kind: "not-requested" as const };
  observation.signal?.throwIfAborted();
  return immutableSnapshot({
    ...target,
    screenshot,
    audit
  });
}

function operationPhaseId(operation: PlaywrightOperationObservation["operation"]): string | undefined {
  const value = operation.source?.references?.phaseId;
  return typeof value === "string" ? value : undefined;
}

async function collectAudit(scan: () => ReturnType<AxeAuditRunner>, signal?: AbortSignal): Promise<AxeAuditEvidence> {
  try {
    signal?.throwIfAborted();
    return immutableSnapshot({ kind: "completed", report: await scan() });
  } catch (error) {
    if (signal?.aborted) throw error;
    return immutableSnapshot({ kind: "failed", error: errorToJourneyRunError(error) });
  }
}
