import type { Immutable } from "@openuji/journey-core";
import type { ArtifactScope } from "@openuji/journey-plugin";
import type { JourneyExecutionDescriptor, JourneyPlanOperation, JourneyRunError } from "@openuji/journey-runner";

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
  hierarchy?: NativeCapture<Readonly<{ nodes: H; artifact: NativeArtifact }>>;
  metrics?: NativeCapture<M>;
  screenshot?: NativeCapture<NativeArtifact>;
  notApplicable?: Readonly<{ phaseId: string; reason: string }>;
  checks: readonly NativeHierarchyCheck[];
}>;
export type NativeAccessibilityEvidence<H, M> =
  | Readonly<{ kind: "execution-started"; execution: Immutable<JourneyExecutionDescriptor> }>
  | Readonly<{ kind: "operation-observed"; evidence: NativeOperationEvidence<H, M> }>;
