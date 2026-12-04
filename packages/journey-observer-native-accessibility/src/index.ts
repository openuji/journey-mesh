/**
 * Native accessibility capture shared by the Android and iOS observers: the journal, hierarchy, metrics
 * and screenshot captures, assessments and measurements. A platform contributes only its identity and
 * hierarchy rules.
 */
import { immutableSnapshot, type JourneyMeasurement, type JourneyObserverOutput } from "@openuji/journey-core";
import { booleanOption, defineExecutorObserverPlugin, knownOptions, requiredString, stringArray, type Contract } from "@openuji/journey-plugin";
import { errorToJourneyRunError, type JourneyExecutionDescriptor, type JourneyPlanOperation, type RunResult } from "@openuji/journey-runner";
import {
  assessNativeOperations, nativeAccessibilityFindings, nativeAccessibilityKind,
  type NativeAccessibilityEvidence, type NativeAccessibilityObserverOutput, type NativeArtifactWriter, type NativeCapture, type NativeHierarchyCheck,
  type NativeOperationEvidence, type NativePlatform
} from "./evidence.js";

export * from "./evidence.js";

/** Everything that differs between native platforms: how a captured hierarchy is redacted, parsed and checked. */
export type NativeHierarchyRules<H, M> = Readonly<{
  /** Remove secret values from captured source before it is parsed or stored. */
  redact(xml: string): string;
  parse(xml: string): H;
  check(hierarchy: H, metrics: Partial<M>): readonly NativeHierarchyCheck[];
}>;

/** The read-only inspection this observer needs from a native executor's session. */
export type NativeInspectionSession<M> = Readonly<{
  source(): Promise<string>;
  screenshot(): Promise<string>;
  deviceMetrics(): Promise<M>;
}>;

/** What a native executor's observation contract offers per operation; Appium's Android and iOS contracts satisfy it. */
export type NativeOperationObservation<M> = Readonly<{
  execution: JourneyExecutionDescriptor;
  signal?: AbortSignal;
}> & (
  | Readonly<{
      stage: "state-asserted" | "transition-ready";
      operation: JourneyPlanOperation;
      session: NativeInspectionSession<M>;
      targets: readonly Readonly<{ elementId: string }>[];
      expectedMatchCount: number;
    }>
  | Readonly<{ stage: "transition-completed"; operation: JourneyPlanOperation }>
  | Readonly<{ stage: "control-flow-recorded"; operation: JourneyPlanOperation }>
);

export type NativeAccessibilityObserverOptions = Readonly<{
  reportId: string;
  writeArtifact: NativeArtifactWriter;
  screenshots?: boolean;
  strict?: boolean;
  operationIds?: readonly string[];
  excludedPhaseIds?: readonly string[];
  now?: () => string;
}>;
export type NativeAccessibilityObserver<Id extends string, H, M> = {
  readonly name: string;
  readonly version: string;
  readonly evidence: readonly NativeAccessibilityEvidence<H, M>[];
  onExecutionStarted(input: { readonly execution: JourneyExecutionDescriptor }): void;
  observeOperation(observation: NativeOperationObservation<M>): Promise<void>;
  output(result: RunResult): NativeAccessibilityObserverOutput<Id, H, M>;
};

export function nativeAccessibilityObserver<Id extends string, H, M>(
  platform: NativePlatform<Id>, rules: NativeHierarchyRules<H, M>, options: NativeAccessibilityObserverOptions
): NativeAccessibilityObserver<Id, H, M> {
  const operationIds = options.operationIds && Object.freeze([...options.operationIds]);
  const configuredOptions = Object.freeze({
    ...options,
    excludedPhaseIds: Object.freeze([...(options.excludedPhaseIds ?? [])])
  });
  // The append boundary owns mutable storage. Every fact and published view is immutable.
  const facts: NativeAccessibilityEvidence<H, M>[] = [];
  return {
    name: `@openuji/journey-observer-${platform.id}-accessibility`, version: "0.1.0",
    get evidence() { return Object.freeze([...facts]); },
    onExecutionStarted({ execution }) { facts.push(immutableSnapshot({ kind: "execution-started" as const, execution })); },
    async observeOperation(observation) {
      observation.signal?.throwIfAborted();
      const collected = await collectNativeEvidence(platform, rules, observation, configuredOptions, facts.length);
      observation.signal?.throwIfAborted();
      facts.push(Object.freeze({ kind: "operation-observed", evidence: collected }));
    },
    output(result) {
      const evidence = facts.filter((fact) => fact.kind === "execution-started" ? fact.execution.runId === result.runId : fact.evidence.runId === result.runId);
      const assessments = assessNativeOperations(platform, evidence, result, operationIds);
      const measurements: JourneyMeasurement[] = result.evidence.executions.map((execution) => {
        const items = assessments.filter((item) => item.executionId === execution.executionId);
        const checked = items.filter((item) => item.status === "checked");
        const complete = result.executions.find((item) => item.executionId === execution.executionId)?.outcome.kind === "passed" && !items.some((item) => item.status === "error" || item.status === "skipped");
        return {
          id: `${platform.id}/hierarchy-findings`, label: `${platform.label} hierarchy findings across checks`,
          method: `${platform.id}-hierarchy-heuristics`, unit: "finding", aggregation: "sum-across-checks",
          scope: {
            runId: result.runId, executionId: execution.executionId, inputModeId: execution.inputModeId,
            operationIds: operationIds ?? execution.operations.map((op) => op.operationId)
          },
          status: !checked.length ? "unavailable" : complete ? "available" : "partial",
          value: checked.length ? checked.flatMap((item) => item.checks).filter((check) => check.status === "finding").length : null,
          ...(!checked.length ? { reason: "No completed hierarchy checks." } : !complete ? { reason: "Execution or hierarchy collection did not complete." } : {})
        };
      });
      const findings = nativeAccessibilityFindings(evidence, result.runId);
      const metadata = immutableSnapshot({
        reportId: configuredOptions.reportId, createdAt: (configuredOptions.now ?? (() => new Date().toISOString()))(),
        strict: configuredOptions.strict ?? false, operationIds
      });
      const errors = [
        ...nativeCaptureErrors(platform, evidence),
        ...(configuredOptions.strict && findings.length ? [{ name: `${platform.typeName}StrictError`, message: `${platform.label} hierarchy checks recorded ${findings.length} potential finding(s).` }] : [])
      ];
      return Object.freeze({
        id: metadata.reportId, kind: nativeAccessibilityKind(platform), measurements: immutableSnapshot(measurements),
        evidence: Object.freeze({ ...metadata, journal: Object.freeze(evidence) }), errors: immutableSnapshot(errors)
      });
    }
  };
}

async function collectNativeEvidence<H, M>(
  platform: NativePlatform, rules: NativeHierarchyRules<H, M>, observation: NativeOperationObservation<M>, options: NativeAccessibilityObserverOptions, index: number
): Promise<NativeOperationEvidence<H, M>> {
  // Snapshot before reading a device, clock, or artifact writer.
  const target = immutableSnapshot({ runId: observation.execution.runId, executionId: observation.execution.executionId, inputModeId: observation.execution.inputMode.id, operation: observation.operation, stage: observation.stage });
  const phaseId = operationPhaseId(observation.operation);
  if (phaseId && options.excludedPhaseIds?.includes(phaseId)) {
    return immutableSnapshot({
      ...target,
      notApplicable: { phaseId, reason: `Phase ${phaseId} is excluded from accessibility capture.` },
      checks: []
    });
  }
  if (observation.stage === "transition-completed" || observation.stage === "control-flow-recorded") return immutableSnapshot({ ...target, checks: [] });
  const signal = observation.signal;
  signal?.throwIfAborted();
  const targets = Object.freeze(observation.targets.map((element) => element.elementId));
  const expectedMatchCount = observation.expectedMatchCount;
  const prefix = `${platform.id}-${identityHash(JSON.stringify([target.runId, target.executionId, target.operation.id]))}-${index}`;
  const scope = { runId: target.runId, executionId: target.executionId, inputModeId: target.inputModeId, operationId: target.operation.id };
  const hierarchy = await capture(async () => {
    const xml = rules.redact(await observation.session.source());
    signal?.throwIfAborted();
    const nodes = rules.parse(xml);
    const { href } = await options.writeArtifact({ name: `${prefix}.hierarchy.xml`, data: xml, contentType: "application/xml", scope });
    return { nodes, artifact: { href } };
  }, signal);
  signal?.throwIfAborted();
  const metrics = await capture(() => observation.session.deviceMetrics(), signal);
  signal?.throwIfAborted();
  const screenshot = options.screenshots ? await capture(async () => {
    const data = Buffer.from(await observation.session.screenshot(), "base64");
    signal?.throwIfAborted();
    if (!data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error("Native screenshot is not a PNG image");
    const { href } = await options.writeArtifact({ name: `${prefix}.png`, data, contentType: "image/png", scope });
    return { href };
  }, signal) : { kind: "not-requested" as const };
  signal?.throwIfAborted();
  const checks = hierarchy.kind === "captured" ? rules.check(hierarchy.value.nodes, metrics.kind === "captured" ? metrics.value : {}) : [];
  return immutableSnapshot({ ...target, expectedMatchCount, targets, hierarchy, metrics, screenshot, checks });
}

function operationPhaseId(operation: JourneyPlanOperation): string | undefined {
  const value = operation.source?.references?.phaseId;
  return typeof value === "string" ? value : undefined;
}

function nativeCaptureErrors<H, M>(platform: NativePlatform, evidence: readonly NativeAccessibilityEvidence<H, M>[]): { name: string; message: string }[] {
  const errors: { name: string; message: string }[] = [];
  for (const fact of evidence) {
    if (fact.kind !== "operation-observed") continue;
    const { operation, hierarchy, metrics, screenshot } = fact.evidence;
    for (const [kind, item] of [["hierarchy", hierarchy], ["metrics", metrics], ["screenshot", screenshot]] as const) {
      if (item?.kind === "failed") {
        errors.push({ name: `${platform.typeName}CaptureError`, message: `${platform.label} ${kind} capture failed for ${operation.id}: ${item.error.message}` });
      }
    }
  }
  return errors;
}

async function capture<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<NativeCapture<T>> {
  try {
    signal?.throwIfAborted();
    return { kind: "captured", value: await read() };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "failed", error: errorToJourneyRunError(error) };
  }
}
function identityHash(value: string): string {
  return [...value].reduce((hash, char) => BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n), 14695981039346656037n).toString(16);
}

/** The executor-observer plugin of a native platform: shared options, the platform's contract and observer. */
export function nativeAccessibilityPlugin<O>(
  observationContract: Contract<O>,
  createObserver: (options: NativeAccessibilityObserverOptions) => O & { output(result: RunResult): JourneyObserverOutput }
) {
  return defineExecutorObserverPlugin({
    kind: "executor-observer", observationContract,
    parse(options) {
      knownOptions(options, ["reportId", "strict", "screenshots", "excludedPhaseIds"]);
      return {
        reportId: requiredString(options.reportId, "reportId"), strict: booleanOption(options.strict), screenshots: booleanOption(options.screenshots, true),
        ...(options.excludedPhaseIds !== undefined ? { excludedPhaseIds: stringArray(options.excludedPhaseIds, "excludedPhaseIds") } : {})
      };
    },
    create(settings, context) {
      const observer = createObserver({ ...settings, operationIds: context.operations.map((operation) => operation.id), writeArtifact: (input) => context.artifacts.write(input) });
      return { observer, output: ({ result }) => observer.output(result) };
    }
  });
}
