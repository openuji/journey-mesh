import { immutableSnapshot, type JourneyMeasurement } from "@openuji/journey-core";
import type { IosAppiumExecutionObserver, IosAppiumOperationObservation } from "@openuji/journey-executor-appium/observation";
import { errorToJourneyRunError, type RunResult } from "@openuji/journey-runner";
import type { IosAccessibilityEvidence, IosArtifactWriter, IosCapture, IosOperationEvidence } from "./evidence.js";
import { checkIosHierarchy, parseIosHierarchy, redactIosHierarchy } from "./hierarchy.js";
import { assessIosOperations, iosAccessibilityFindings, iosAccessibilityKind } from "./classify.js";
import type { IosAccessibilityObserverOutput } from "./output.js";

export * from "./evidence-entry.js";
export { checkIosHierarchy, parseIosHierarchy, redactIosHierarchy } from "./hierarchy.js";

export type IosAccessibilityObserverOptions = Readonly<{
  reportId: string;
  writeArtifact: IosArtifactWriter;
  screenshots?: boolean;
  strict?: boolean;
  excludedPhaseIds?: readonly string[];
  now?: () => string;
}>;
export type IosAccessibilityObserver = IosAppiumExecutionObserver & {
  readonly evidence: readonly IosAccessibilityEvidence[];
  output(result: RunResult): IosAccessibilityObserverOutput;
};

export function iosAccessibilityObserver(options: IosAccessibilityObserverOptions): IosAccessibilityObserver {
  const configuredOptions = Object.freeze({
    ...options,
    excludedPhaseIds: Object.freeze([...(options.excludedPhaseIds ?? [])])
  });
  let facts: readonly IosAccessibilityEvidence[] = Object.freeze([]);
  const append = (fact: IosAccessibilityEvidence) => {
    facts = Object.freeze([...facts, immutableSnapshot(fact)]);
  };
  return {
    name: "@openuji/journey-observer-ios-accessibility",
    version: "0.1.0",
    get evidence() {
      return facts;
    },
    onExecutionStarted({ execution }) {
      append(immutableSnapshot({ kind: "execution-started", execution }));
    },
    async observeOperation(observation) {
      observation.signal?.throwIfAborted();
      const collected = await collectIosEvidence(observation, configuredOptions, facts.length);
      observation.signal?.throwIfAborted();
      append({ kind: "operation-observed", evidence: collected });
    },
    output(result) {
      const evidence = facts.filter((fact) =>
        fact.kind === "execution-started" ? fact.execution.runId === result.runId : fact.evidence.runId === result.runId
      );
      const assessments = assessIosOperations(evidence, result);
      const measurements: JourneyMeasurement[] = result.evidence.executions.map((execution) => {
        const items = assessments.filter((item) => item.executionId === execution.executionId);
        const checked = items.filter((item) => item.status === "checked");
        const complete =
          result.executions.find((item) => item.executionId === execution.executionId)?.outcome.kind === "passed" &&
          !items.some((item) => item.status === "error" || item.status === "skipped");
        return {
          id: "ios/hierarchy-findings",
          label: "iOS hierarchy findings across checks",
          method: "ios-hierarchy-heuristics",
          unit: "finding",
          aggregation: "sum-across-checks",
          scope: {
            runId: result.runId,
            executionId: execution.executionId,
            inputModeId: execution.inputModeId,
            operationIds: execution.operations.map((op) => op.operationId)
          },
          status: !checked.length ? "unavailable" : complete ? "available" : "partial",
          value: checked.length ? checked.flatMap((item) => item.checks).filter((check) => check.status === "finding").length : null,
          ...(!checked.length
            ? { reason: "No completed hierarchy checks." }
            : !complete
              ? { reason: "Execution or hierarchy collection did not complete." }
              : {})
        };
      });
      const findings = iosAccessibilityFindings(evidence, result.runId);
      const recorded = {
        reportId: configuredOptions.reportId,
        createdAt: (configuredOptions.now ?? (() => new Date().toISOString()))(),
        strict: configuredOptions.strict ?? false,
        journal: evidence
      };
      const errors = [
        ...iosCaptureErrors(evidence),
        ...(configuredOptions.strict && findings.length
          ? [{ name: "IosStrictError", message: `iOS hierarchy checks recorded ${findings.length} potential finding(s).` }]
          : [])
      ];
      return immutableSnapshot({
        id: configuredOptions.reportId,
        kind: iosAccessibilityKind,
        measurements,
        evidence: recorded,
        errors
      });
    }
  };
}

function iosCaptureErrors(evidence: readonly IosAccessibilityEvidence[]): { name: string; message: string }[] {
  const errors: { name: string; message: string }[] = [];
  for (const fact of evidence) {
    if (fact.kind !== "operation-observed") continue;
    const { operation, hierarchy, metrics, screenshot } = fact.evidence;
    for (const [kind, item] of [["hierarchy", hierarchy], ["metrics", metrics], ["screenshot", screenshot]] as const) {
      if (item?.kind === "failed") {
        errors.push({ name: "IosCaptureError", message: `iOS ${kind} capture failed for ${operation.id}: ${item.error.message}` });
      }
    }
  }
  return errors;
}

async function collectIosEvidence(
  observation: IosAppiumOperationObservation,
  options: IosAccessibilityObserverOptions,
  index: number
): Promise<IosOperationEvidence> {
  const target = immutableSnapshot({
    runId: observation.execution.runId,
    executionId: observation.execution.executionId,
    inputModeId: observation.execution.inputMode.id,
    operation: observation.operation,
    stage: observation.stage
  });
  const phaseId = operationPhaseId(observation.operation);
  if (phaseId && options.excludedPhaseIds?.includes(phaseId)) {
    return immutableSnapshot({
      ...target,
      notApplicable: { phaseId, reason: `Phase ${phaseId} is excluded from accessibility capture.` },
      checks: []
    });
  }
  if (observation.stage === "transition-completed" || observation.stage === "control-flow-recorded") {
    return immutableSnapshot({ ...target, checks: [] });
  }
  const signal = observation.signal;
  signal?.throwIfAborted();
  const targets = Object.freeze(observation.targets.map((element) => element.elementId));
  const expectedMatchCount = observation.expectedMatchCount;
  const prefix = `ios-${identityHash(JSON.stringify([target.runId, target.executionId, target.operation.id]))}-${index}`;
  const hierarchy = await capture(async () => {
    const xml = redactIosHierarchy(await observation.session.source());
    signal?.throwIfAborted();
    const nodes = parseIosHierarchy(xml);
    const { href } = await options.writeArtifact({
      name: `${prefix}.hierarchy.xml`,
      data: xml,
      contentType: "application/xml",
      scope: {
        runId: target.runId,
        executionId: target.executionId,
        inputModeId: target.inputModeId,
        operationId: target.operation.id
      }
    });
    return { nodes, artifact: { href } };
  }, signal);
  signal?.throwIfAborted();
  const metrics = await capture(() => observation.session.deviceMetrics(), signal);
  signal?.throwIfAborted();
  const screenshot = options.screenshots
    ? await capture(async () => {
        const data = Buffer.from(await observation.session.screenshot(), "base64");
        signal?.throwIfAborted();
        if (!data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
          throw new Error("Native screenshot is not a PNG image");
        }
        const { href } = await options.writeArtifact({
          name: `${prefix}.png`,
          data,
          contentType: "image/png",
          scope: {
            runId: target.runId,
            executionId: target.executionId,
            inputModeId: target.inputModeId,
            operationId: target.operation.id
          }
        });
        return { href };
      }, signal)
    : { kind: "not-requested" as const };
  signal?.throwIfAborted();
  const checks =
    hierarchy.kind === "captured"
      ? checkIosHierarchy(hierarchy.value.nodes, metrics.kind === "captured" ? metrics.value : {})
      : [];
  return immutableSnapshot({ ...target, expectedMatchCount, targets, hierarchy, metrics, screenshot, checks });
}

function operationPhaseId(operation: IosAppiumOperationObservation["operation"]): string | undefined {
  const value = operation.source?.references?.phaseId;
  return typeof value === "string" ? value : undefined;
}

async function capture<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<IosCapture<T>> {
  try {
    signal?.throwIfAborted();
    return { kind: "captured", value: await read() };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "failed", error: errorToJourneyRunError(error) };
  }
}

function identityHash(value: string): string {
  return [...value]
    .reduce((hash, char) => BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n), 14695981039346656037n)
    .toString(16);
}
