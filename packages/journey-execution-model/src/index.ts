import {
  immutableSnapshot,
  type JourneyOperation as CoreJourneyOperation,
  type JourneyPlan as CoreJourneyPlan
} from "@openuji/journey-core";

export type LabeledRef = {
  id: string;
  label?: string;
};

export type JourneyEntryRef = LabeledRef & {
  stateId: string;
};

export type EntryBindingRef = LabeledRef & {
  value: string;
};

export type AccessibleFeature = LabeledRef & {
  name: string;
  /** '*' leaves this feature unconstrained in the execution model. */
  value: string;
};

export type ResolvedAccessibleLocator = LabeledRef & {
  /** Opaque CustomLocator extensions, interpreted only by a compatible executor. */
  extensions?: Readonly<Record<string, unknown>>;
  /** Model role identifier. Executors map its vocabulary to their runtime or reject it. */
  role?: string;
  accessibleName?: string;
  accessibleDescription?: string;
  features: readonly AccessibleFeature[];
  contexts: readonly ResolvedAccessibleLocator[];
};

export type ResolvedInputModality = LabeledRef;

export const keyboardInputModalityId = "observability:keyboard" as const;
/** Producer-defined text entry; UJG Operability does not model value entry. */
export const keyboardTextEntryInputModalityId = "urn:openuji:input-modality:keyboard-text-entry" as const;
export const pointerInputModalityId = "observability:pointer" as const;
export const touchInputModalityId = "urn:openuji:input:touch" as const;

/** Operability move kinds that executors perform and that discovery reports. */
export const nextStopMoveKindId = "operability:nextStop" as const;
export const previousStopMoveKindId = "operability:previousStop" as const;
export const firstItemMoveKindId = "operability:firstItem" as const;
export const lastItemMoveKindId = "operability:lastItem" as const;
export const nextItemMoveKindId = "operability:nextItem" as const;
export const previousItemMoveKindId = "operability:previousItem" as const;
export const pointAtMoveKindId = "operability:pointAt" as const;
export const swipeDownMoveKindId = "urn:openuji:move:swipe-down" as const;

/** Built-in conveniences, not an exhaustive list of executable modalities. */
export const journeyInputModalityIds = [
  keyboardTextEntryInputModalityId,
  keyboardInputModalityId,
  pointerInputModalityId,
  touchInputModalityId
] as const;

/** @deprecated Use string; modality IDs are open model identifiers. */
export type JourneyInputModalityId = string;

/** @deprecated Use ResolvedInputModality; this alias does not restrict modality IDs. */
export type ResolvedJourneyInputModality = ResolvedInputModality;

export type ResolvedInputModalityProfile = LabeledRef & {
  modalities: readonly ResolvedInputModality[];
};

export type ResolvedSurfaceInstanceResolver = LabeledRef & {
  instanceKeyFeature: AccessibleFeature;
};

export type ResolvedObservationBinding = LabeledRef & {
  surfaceId: string;
  eventId: string;
  eventLabel?: string;
  expectedMatchCount?: number;
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[];
  locators: readonly ResolvedAccessibleLocator[];
  surfaceInstanceResolver?: ResolvedSurfaceInstanceResolver;
};

export type ResolvedStateObservation = {
  stateId: string;
  stateLabel?: string;
  surfaceId: string;
  surfaceLabel?: string;
  expectedMatchCount: number;
  bindings: readonly ResolvedObservationBinding[];
};

export type ResolvedStateObservationTarget = {
  observation: ResolvedStateObservation;
  expectedMatchCount: number;
  bindings: readonly ResolvedObservationBinding[];
};

export type GraphVertexRef = LabeledRef & {
  type: "State" | "CompositeState" | "JourneyExit";
};

export type ResolvedTransitionActivation = {
  transitionId: string;
  transitionLabel?: string;
  eventId: string;
  eventLabel?: string;
  from: GraphVertexRef;
  to: GraphVertexRef;
  effectRef?: string;
  surfaceId: string;
  surfaceLabel?: string;
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[];
  bindings: readonly ResolvedObservationBinding[];
};

export type ResolvedArtifact = LabeledRef & {
  nameRef?: string;
  name?: string;
  sourceTouchpointRef?: string;
  targetTouchpointRefs: readonly string[];
};

export type ResolvedEffect = LabeledRef & {
  producedRefs: readonly string[];
  consumedRefs: readonly string[];
  produced: readonly ResolvedArtifact[];
  consumed: readonly ResolvedArtifact[];
};

export type JourneySourceReferenceValue = string | readonly string[];

export type JourneySourceReferences = Readonly<Record<string, JourneySourceReferenceValue>>;

export type JourneyPlanSource = {
  readonly model: string;
  readonly documentId?: string;
  readonly references?: JourneySourceReferences;
};

export type JourneyOperationSource = {
  readonly references?: JourneySourceReferences;
};

export type JourneyPlanOperationKind = "state" | "transition" | "control-flow";

export type JourneyPlanOperationBase<K extends JourneyPlanOperationKind> = CoreJourneyOperation<K> & {
  /**
   * The configured journey this operation belongs to when several journeys are composed into one plan.
   * Hosts route execution by segment; `source` stays provenance only.
   */
  segment?: string;
  actorId: string;
  touchpointId: string;
  entry: JourneyEntryRef;
  entryBinding?: EntryBindingRef;
  /**
   * Whether to open an entry before this operation. `true` opens even when the session already has that entry
   * open; `false` never opens. Absent, an entry opens when the operation's entry binding differs from the open one.
   */
  opensEntry?: boolean;
  /**
   * The entry to open when it is not the operation's own `entry` and `entryBinding`, for example an outer frame
   * whose child the operation observes. Only with `opensEntry: true`. The operation keeps its own entry context.
   */
  entryOpening?: EntryOpening;
  source?: JourneyOperationSource;
};

/** An entry and the binding that opens it. */
export type EntryOpening = Readonly<{ entry: JourneyEntryRef; entryBinding: EntryBindingRef }>;

type EntryContext = Pick<JourneyPlanOperationBase<JourneyPlanOperationKind>, "id" | "entry" | "entryBinding" | "opensEntry" | "entryOpening">;

/** The entry an operation opens when it opens one: its explicit opening, or else its own entry context. */
export function entryOpeningOf(operation: EntryContext): EntryOpening | undefined {
  if (operation.entryOpening) return operation.entryOpening;
  return operation.entryBinding ? { entry: operation.entry, entryBinding: operation.entryBinding } : undefined;
}

/** Why an operation's opening instruction cannot be followed, if it cannot. */
export function entryOpeningProblem(operation: EntryContext): string | undefined {
  if (operation.entryOpening && operation.opensEntry !== true) return `Operation ${operation.id} names an entry to open but does not open an entry`;
  if (operation.opensEntry === true && !entryOpeningOf(operation)) return `Operation ${operation.id} opens an entry but has no entry binding to open`;
  return undefined;
}

export type StatePlanOperation = JourneyPlanOperationBase<"state"> & {
  state: LabeledRef;
  surface: LabeledRef;
  target: ResolvedStateObservationTarget;
};

/** One declared alternative, independent of runtime performability or platform gestures. */
export type ResolvedTransitionMaterialization = LabeledRef & {
  transitionId: string;
  modality: ResolvedInputModality;
  startLocator?: ResolvedAccessibleLocator;
  sourceStateId?: string;
  direction?: "operability:forward" | "operability:backward";
  steps: readonly ResolvedMaterializationStep[];
  extensions?: Readonly<Record<string, unknown>>;
};

export type ResolvedMaterializationStep = LabeledRef & {
  kind: "move" | "activation" | "shortcut";
  previousStepId?: string;
  locator?: ResolvedAccessibleLocator;
  moveKind?: LabeledRef & { type: "focus" | "move" };
  extensions?: Readonly<Record<string, unknown>>;
};

/** What every transition operation declares, however it is performed. */
type TransitionPlanOperationBase = JourneyPlanOperationBase<"transition"> & {
  transition: LabeledRef & {
    from: string;
    to: string;
    effectRef?: string;
  };
  from: GraphVertexRef;
  to: GraphVertexRef;
  effects: readonly ResolvedEffect[];
};

/** A transition performed by activating its Command: the Command's Surface and activation event. */
export type ActivationBackedTransitionPlanOperation = TransitionPlanOperationBase & {
  surface: LabeledRef;
  activation: ResolvedTransitionActivation;
  /**
   * Declared alternatives. A modality selector chooses at most one for its selected modality and passes it
   * in the InputModalityDecision; executors perform only that chain and never derive missing steps.
   */
  materializations?: readonly ResolvedTransitionMaterialization[];
};

/**
 * A transition without a Command, performed only through one of its declared materializations. It has no
 * Surface, activation event, binding or InputModalityProfile, and nothing stands in for them.
 */
export type MaterializationOnlyTransitionPlanOperation = TransitionPlanOperationBase & {
  surface?: never;
  activation?: never;
  /** Declared alternatives; a modality selector chooses exactly one, and executors perform only that chain. */
  materializations: readonly [ResolvedTransitionMaterialization, ...ResolvedTransitionMaterialization[]];
};

/** A transition is performed either by activating its Command or, without one, through a declared materialization only. */
export type TransitionPlanOperation = ActivationBackedTransitionPlanOperation | MaterializationOnlyTransitionPlanOperation;

export type ControlFlowPlanOperation = JourneyPlanOperationBase<"control-flow"> & {
  transition: LabeledRef & {
    from: string;
    to: string;
    fromExitRef?: string;
    toEntryRef?: string;
  };
  fromExit?: LabeledRef;
  toEntry?: JourneyEntryRef;
};

export type JourneyPlanOperation =
  | StatePlanOperation
  | TransitionPlanOperation
  | ControlFlowPlanOperation;

/**
 * A generic check declared by a model extension and verified by an executor observer.
 * Contains only an opaque kind, operation ID references, and provenance — never model nodes.
 */
export type PlanCheck = Readonly<{
  id: string;
  /** Opaque check kind, owned by the extension that declares it. */
  kind: string;
  /** A state operation in the same plan; checked when that state is asserted. */
  at: string;
  /** An operation in the same plan whose target the check refers to. */
  target?: string;
  label?: string;
  source?: JourneyOperationSource;
}>;

export type JourneyPlan = CoreJourneyPlan<JourneyPlanOperation> & {
  readonly source?: JourneyPlanSource;
  readonly checks?: readonly PlanCheck[];
};

type OperationIndex = ReadonlyMap<string, Readonly<{ count: number; operation: JourneyPlanOperation }>>;

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function indexOperations(operations: readonly JourneyPlanOperation[]): OperationIndex {
  const index = new Map<string, { count: number; operation: JourneyPlanOperation }>();
  for (const operation of operations) {
    const existing = index.get(operation.id);
    if (existing) existing.count++;
    else index.set(operation.id, { count: 1, operation });
  }
  return index;
}

function lookupOperation(
  operations: OperationIndex,
  id: string,
  role: string,
  checkId: string
): JourneyPlanOperation | string {
  const found = operations.get(id);
  if (!found) return `Plan check ${checkId} references unknown ${role} operation ${id}`;
  if (found.count > 1) return `Plan check ${checkId} references ambiguous ${role} operation ${id}`;
  return found.operation;
}

function optionalCheckFieldsProblem(raw: Record<string, unknown>, id: string, operations: OperationIndex): string | undefined {
  if (raw.target !== undefined) {
    if (!isNonEmptyString(raw.target)) return `Plan check ${id} target must be a nonempty string`;
    const target = lookupOperation(operations, raw.target, "target", id);
    if (typeof target === "string") return target;
  }
  if (raw.label !== undefined && typeof raw.label !== "string") return `Plan check ${id} label must be a string`;
  return undefined;
}

function singleCheckProblem(raw: unknown, index: number, operations: OperationIndex, ids: Set<string>): string | undefined {
  if (!isPlainObject(raw)) return `Plan checks[${index}] must be an object`;
  if (!isNonEmptyString(raw.id)) return `Plan checks[${index}].id must be a nonempty string`;
  if (ids.has(raw.id)) return `Duplicate plan check ${raw.id}`;
  ids.add(raw.id);
  if (!isNonEmptyString(raw.kind)) return `Plan check ${raw.id} kind must be a nonempty string`;
  if (!isNonEmptyString(raw.at)) return `Plan check ${raw.id} at must be a nonempty string`;
  const at = lookupOperation(operations, raw.at, "state", raw.id);
  if (typeof at === "string") return at;
  if (at.kind !== "state") return `Plan check ${raw.id} must attach to a state operation, not ${at.kind} ${raw.at}`;
  return optionalCheckFieldsProblem(raw, raw.id, operations);
}

/** Why a plan's `checks` cannot be executed, if any check is structurally malformed or invalid. */
export function planCheckProblem(plan: Pick<JourneyPlan, "operations" | "checks">): string | undefined {
  const rawChecks: unknown = plan.checks;
  if (rawChecks === undefined) return undefined;
  if (!Array.isArray(rawChecks)) return "Plan checks must be an array";
  if (!rawChecks.length) return undefined;
  if (!Array.isArray(plan.operations)) return "Plan operations must be an array";
  const operations = indexOperations(plan.operations);
  const ids = new Set<string>();
  for (let index = 0; index < rawChecks.length; index++) {
    const problem = singleCheckProblem(rawChecks[index], index, operations, ids);
    if (problem) return problem;
  }
  return undefined;
}

/** Detach and deeply freeze a compiled plan as strict JSON data before it crosses into execution. */
export function immutableJourneyPlan<T extends JourneyPlan>(plan: T): T {
  return immutableSnapshot(plan) as T;
}

type InputModalityDecisionBase = {
  inputModeId: string;
  modality: ResolvedInputModality;
};

/** The input for an activation-backed transition: a modality of one InputModalityProfile its activation event requires. */
export type ActivationBackedInputModalityDecision = InputModalityDecisionBase & {
  inputModalityProfile: ResolvedInputModalityProfile;
  /**
   * The declared TransitionMaterialization to perform through `modality`. Absent only when the
   * modality selector allows unmaterialized transitions, or for producer text entry, which types at the current focus.
   */
  materialization?: ResolvedTransitionMaterialization;
};

/** The input for a materialization-only transition: one of its declared materializations, through its own modality, and no InputModalityProfile. */
export type MaterializationOnlyInputModalityDecision = InputModalityDecisionBase & {
  inputModalityProfile?: never;
  materialization: ResolvedTransitionMaterialization;
};

export type InputModalityDecision = ActivationBackedInputModalityDecision | MaterializationOnlyInputModalityDecision;
