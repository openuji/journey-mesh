/**
 * What native accessibility observers record, for consumers of run records.
 * Types and pure helpers only: importing this entry loads no device runtime.
 */
import { immutableSnapshot, type Immutable, type JourneyObserverOutput } from "@openuji/journey-core";
import { observedOperations, routedElsewhere, type ArtifactScope, type ObservedOperation } from "@openuji/journey-plugin";
import type { JourneyExecutionDescriptor, JourneyOutcome, JourneyPlanOperation, JourneyRunError, RunResult } from "@openuji/journey-runner";

/**
 * The identity of one native platform. Every platform-specific name an observer records or a report
 * shows derives from it, so the platforms differ only in their hierarchy rules.
 */
export type NativePlatform<Id extends string = string> = Readonly<{
  /** Lower-case identifier used in kinds, measurement IDs and file names, e.g. `android`. */
  id: Id;
  /** Name shown in labels and messages, e.g. `iOS`. */
  label: string;
  /** Prefix of error names, e.g. `Ios` for `IosCaptureError`. */
  typeName: string;
  /** The executor this observer observes; operations routed to another executor are not this observer's. */
  executorName: string;
}>;

/** `JourneyObserverOutput.kind` of a native accessibility observer. */
export function nativeAccessibilityKind<Id extends string>(platform: NativePlatform<Id>): `${Id}-accessibility` {
  return `${platform.id}-accessibility`;
}

/** A capture registered in the test's artifact store. */
export type NativeArtifact = Readonly<{ href: string }>;
export type NativeArtifactWriter = (input: Readonly<{
  name: string; data: string | Uint8Array; contentType: string; scope?: ArtifactScope;
}>) => Promise<NativeArtifact>;
export type NativeCapture<T> =
  | Readonly<{ kind: "captured"; value: T }>
  | Readonly<{ kind: "not-requested" }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>;
/** The stages at which a native executor offers an operation for observation. */
export type NativeObservationStage = "state-asserted" | "transition-ready" | "transition-completed" | "control-flow-recorded";
/** One heuristic over one actionable node of a captured hierarchy. */
export type NativeHierarchyCheck = Readonly<{
  rule: "actionable-label" | "touch-target-size";
  nodeId: string;
  status: "passed" | "finding" | "unassessed";
  message: string;
}>;
/**
 * What was captured for one operation: `H` is the platform's parsed hierarchy and `M` its device metrics,
 * both deeply readonly. Declared field by field because `Immutable` cannot be reduced over type parameters.
 */
export type NativeOperationEvidence<H, M> = Readonly<{
  runId: string;
  executionId: string;
  inputModeId: string;
  operation: Immutable<JourneyPlanOperation>;
  stage: NativeObservationStage;
  expectedMatchCount?: number;
  targets?: readonly string[];
  hierarchy?: NativeCapture<Readonly<{ nodes: Immutable<H>; artifact: NativeArtifact }>>;
  metrics?: NativeCapture<Immutable<M>>;
  screenshot?: NativeCapture<NativeArtifact>;
  notApplicable?: Readonly<{ phaseId: string; reason: string }>;
  checks: readonly NativeHierarchyCheck[];
}>;
export type NativeAccessibilityEvidence<H, M> =
  | Readonly<{ kind: "execution-started"; execution: Immutable<JourneyExecutionDescriptor> }>
  | Readonly<{ kind: "operation-observed"; evidence: NativeOperationEvidence<H, M> }>;

/** What a native accessibility observer records for a test: capture settings and the journal. */
export type NativeRecordedEvidence<H, M> = Readonly<{
  reportId: string;
  createdAt: string;
  /** Planned operations assigned to this configured executor. Absent in older journals. */
  operationIds?: readonly string[];
  strict: boolean;
  journal: readonly NativeAccessibilityEvidence<H, M>[];
}>;

export type NativeAccessibilityObserverOutput<Id extends string, H, M> = JourneyObserverOutput & Readonly<{
  kind: `${Id}-accessibility`;
  evidence: NativeRecordedEvidence<H, M>;
}>;

/** Recorded outputs are plain JSON: check the shape before relying on it. */
export function isNativeAccessibilityOutput<Id extends string, H, M>(
  platform: NativePlatform<Id>, output: JourneyObserverOutput
): output is NativeAccessibilityObserverOutput<Id, H, M> {
  const evidence = output.evidence as Partial<NativeRecordedEvidence<H, M>> | null;
  return output.kind === nativeAccessibilityKind(platform) && !!evidence && Array.isArray(evidence.journal) && typeof evidence.reportId === "string"
    && (evidence.operationIds === undefined || (Array.isArray(evidence.operationIds) && evidence.operationIds.every((id) => typeof id === "string")));
}

/** How one planned operation of one execution was assessed. */
export type NativeOperationAssessment<H, M> = Readonly<{
  executionId: string; inputModeId: string; operationId: string;
  kind: JourneyPlanOperation["kind"];
  status: "checked" | "skipped" | "not-applicable" | "error";
  reason?: string; outcome?: Immutable<JourneyOutcome>;
  checks: readonly NativeHierarchyCheck[];
  observation?: NativeOperationEvidence<H, M>;
}>;

function otherExecutorReason(target: ObservedOperation<unknown>, platform: NativePlatform, owned?: ReadonlySet<string>): string | undefined {
  if (owned) return owned.has(target.operation.id) ? undefined : "Operation belongs to another configured executor.";
  if (routedElsewhere(target, platform.executorName)) return `Operation was routed to executor ${target.attempted!.executor!.name}; no native hierarchy was observed.`;
  return undefined;
}

/** Every planned operation of every execution, once, with why it was or was not checked. Pure. */
export function assessNativeOperations<H, M>(
  platform: NativePlatform, evidence: readonly NativeAccessibilityEvidence<H, M>[], result: RunResult, operationIds?: readonly string[]
): readonly Immutable<NativeOperationAssessment<H, M>>[] {
  const owned = operationIds && new Set(operationIds);
  return immutableSnapshot(observedOperations<NativeOperationEvidence<H, M>>(evidence, result).map((target): NativeOperationAssessment<H, M> => {
    const { observed: observation, attempted, operation } = target;
    const base = { executionId: target.executionId, inputModeId: target.inputModeId, operationId: operation.id, kind: operation.kind, ...(attempted ? { outcome: attempted.outcome } : {}), checks: observation?.checks ?? [], ...(observation ? { observation } : {}) };
    const reason = otherExecutorReason(target, platform, owned) ?? observation?.notApplicable?.reason;
    if (reason) return { ...base, status: "not-applicable", reason };
    if (operation.kind === "control-flow" || observation?.stage === "control-flow-recorded") return { ...base, status: "not-applicable", reason: "Control flow has no native surface." };
    if (observation?.stage === "transition-completed") return { ...base, status: "not-applicable", reason: "No-input transition completed without a native target." };
    if (!observation) return { ...base, status: "skipped", reason: attempted?.outcome.kind === "failed" ? `Operation failed before hierarchy collection: ${attempted.outcome.error.message}` : "No native evidence was collected before execution ended." };
    if ([observation.hierarchy, observation.metrics, observation.screenshot].some((capture) => capture?.kind === "failed")) return { ...base, status: "error", reason: "Configured native evidence collection did not complete." };
    return { ...base, status: "checked" };
  }));
}

/** Strict policy examines all completed checks, including superseded observations. */
export function nativeAccessibilityFindings<H, M>(evidence: readonly NativeAccessibilityEvidence<H, M>[], runId: string): readonly NativeHierarchyCheck[] {
  return Object.freeze(evidence.flatMap((fact) => fact.kind === "operation-observed" && fact.evidence.runId === runId ? fact.evidence.checks.filter((check) => check.status === "finding") : []));
}
