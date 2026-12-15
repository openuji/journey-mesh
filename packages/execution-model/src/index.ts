import {
  immutableSnapshot,
  type JourneyOperation as CoreJourneyOperation,
  type JourneyPlan as CoreJourneyPlan
} from "@journey-mesh/core";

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

/** The locator of the member that an end of a movement lies at or in, and the locators of the members around that one, outermost first. */
export type ResolvedEndpoint = Readonly<{ locator: ResolvedAccessibleLocator; within: readonly ResolvedAccessibleLocator[] }>;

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

/**
 * Observable Surface contract for a transition (for example, a Command's Surface and activation
 * ObservationEvent). Absent when the transition has no observable Surface of its own.
 */
export type ResolvedTransitionObservation = Readonly<{
  surface: LabeledRef;
  event: LabeledRef;
  bindings: readonly ResolvedObservationBinding[];
}>;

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

/** Fields shared by executable plan operations and unresolved interaction requirements on a resolved path. */
export type JourneyStepBase<K extends string> = CoreJourneyOperation<K> & {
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

export type JourneyPlanOperationBase<K extends JourneyPlanOperationKind> = JourneyStepBase<K>;

/** Any positioned step whose entry, actor, touchpoint and segment can be routed or opened. */
export type EntryTarget = JourneyStepBase<string>;

/** An entry and the binding that opens it. */
export type EntryOpening = Readonly<{ entry: JourneyEntryRef; entryBinding: EntryBindingRef }>;

type EntryContext = Pick<JourneyStepBase<string>, "id" | "entry" | "entryBinding" | "opensEntry" | "entryOpening">;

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
  sourceLocator?: ResolvedAccessibleLocator;
  destinationLocator?: ResolvedAccessibleLocator;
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

/**
 * An interactive transition's declared ways of performing it and optional InputModalityProfile
 * constraints (resolved from an applicable ObservationEvent; empty when no InputModalityProfile
 * constrains selection). At least one of `requiredInputModalityProfiles` or `materializations`
 * must be non-empty, enforced at the runtime plan boundary.
 */
export type TransitionInputInteraction = Readonly<{
  kind: "input";
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[];
  materializations: readonly ResolvedTransitionMaterialization[];
  /** Other ways to go on after a declared one failed. None of them is ever chosen in its place. */
  fallbacks?: readonly ResolvedTransitionMaterialization[];
}>;

/** Whether performing a transition requires user input and, if so, what alternatives and constraints apply. */
export type TransitionInteraction =
  | Readonly<{ kind: "none" }>
  | TransitionInputInteraction;

/**
 * Expected Graph progression from `from` to `to`, with its modeled effects, declared interaction
 * contract, and optional observable Surface contract.
 */
export type TransitionPlanOperation = JourneyPlanOperationBase<"transition"> & {
  transition: LabeledRef & {
    from: string;
    to: string;
    effectRef?: string;
  };
  from: GraphVertexRef;
  to: GraphVertexRef;
  effects: readonly ResolvedEffect[];
  interaction: TransitionInteraction;
  observation?: ResolvedTransitionObservation;
};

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

/**
 * A movement on a resolved path that requires user interaction before any materialization is bound.
 * Distinct from `TransitionPlanOperation` and never assignable to `JourneyPlanOperation`.
 */
export type RequiredMovement = Omit<TransitionPlanOperation, "kind" | "interaction"> & Readonly<{
  kind: "required-movement";
  /** Optional InputModalityProfile constraints resolved from an applicable ObservationEvent. */
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[];
  /** The direction an AdjacentTransition is crossed in. */
  direction?: "forward" | "backward";
  /** The active States the movement is taken from. */
  sourceStates: readonly string[];
  /** How the State it leads to is observed, when it leads to one. */
  destination?: ResolvedStateObservationTarget;
  /** The collection member at or around each end of the movement, as the page shows it. An end that lies in no member has none. */
  sourceLocator?: ResolvedEndpoint;
  destinationLocator?: ResolvedEndpoint;
}>;

/** One step of a resolved path before interaction requirements are completed into executable operations. */
export type ResolvedPathStep =
  | StatePlanOperation
  | ControlFlowPlanOperation
  | RequiredMovement;

export type JourneyPlanOperation =
  | StatePlanOperation
  | TransitionPlanOperation
  | ControlFlowPlanOperation;

/**
 * What a model asks an executor to recognize where a path lacks concrete information: the members of one collection, as
 * the page shows them within the members that enclose them. The executor reports what it finds and decides nothing.
 */
export type MemberRecognition = Readonly<{
  collection: string;
  /** The members that enclose the collection, outermost first, which what is found inside it is found within. */
  within: readonly ResolvedAccessibleLocator[];
  /** How a member is found: the observation bindings of its State, scoped by the enclosing members. */
  members: readonly ResolvedObservationBinding[];
  /** The locators each member is matched against, within the same enclosing members. */
  qualifiers: readonly ResolvedAccessibleLocator[];
  /** Whether the arrival is asked for too: the member the user is meant to start at, and the one holding focus. */
  arrival: boolean;
}>;

/**
 * What a model asks an executor to read where a path lacks the entry that an EntrySelector selects: the value that the
 * object a Command is invoked on declares, before the Command is taken. The executor reports it and decides nothing.
 */
export type SelectionRecognition = Readonly<{
  selector: string;
  /** How that object is found: the observation bindings of the Command, scoped by the members it lies in. */
  target: readonly ResolvedObservationBinding[];
}>;

/** Either an executable plan operation or an unresolved interaction requirement on an ordered path. */
export type JourneyStep = JourneyPlanOperation | RequiredMovement;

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

type StepIndex = ReadonlyMap<string, Readonly<{ count: number; step: JourneyStep }>>;

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function indexSteps(steps: readonly JourneyStep[]): StepIndex {
  const index = new Map<string, { count: number; step: JourneyStep }>();
  for (const step of steps) {
    const existing = index.get(step.id);
    if (existing) existing.count++;
    else index.set(step.id, { count: 1, step });
  }
  return index;
}

function lookupStep(
  steps: StepIndex,
  id: string,
  role: string,
  checkId: string
): JourneyStep | string {
  const found = steps.get(id);
  if (!found) return `Plan check ${checkId} references unknown ${role} operation ${id}`;
  if (found.count > 1) return `Plan check ${checkId} references ambiguous ${role} operation ${id}`;
  return found.step;
}

function optionalCheckFieldsProblem(raw: Record<string, unknown>, id: string, steps: StepIndex): string | undefined {
  if (raw.target !== undefined) {
    if (!isNonEmptyString(raw.target)) return `Plan check ${id} target must be a nonempty string`;
    const target = lookupStep(steps, raw.target, "target", id);
    if (typeof target === "string") return target;
  }
  if (raw.label !== undefined && typeof raw.label !== "string") return `Plan check ${id} label must be a string`;
  return undefined;
}

function singleCheckProblem(raw: unknown, index: number, steps: StepIndex, ids: Set<string>): string | undefined {
  if (!isPlainObject(raw)) return `Plan checks[${index}] must be an object`;
  if (!isNonEmptyString(raw.id)) return `Plan checks[${index}].id must be a nonempty string`;
  if (ids.has(raw.id)) return `Duplicate plan check ${raw.id}`;
  ids.add(raw.id);
  if (!isNonEmptyString(raw.kind)) return `Plan check ${raw.id} kind must be a nonempty string`;
  if (!isNonEmptyString(raw.at)) return `Plan check ${raw.id} at must be a nonempty string`;
  const at = lookupStep(steps, raw.at, "state", raw.id);
  if (typeof at === "string") return at;
  if (at.kind !== "state") return `Plan check ${raw.id} must attach to a state operation, not ${at.kind} ${raw.at}`;
  return optionalCheckFieldsProblem(raw, raw.id, steps);
}

/** Why `checks` cannot attach to the ordered `steps` of a plan or resolved path, if any check is invalid. */
export function stepCheckProblem(steps: readonly JourneyStep[], checks?: readonly PlanCheck[]): string | undefined {
  const rawChecks: unknown = checks;
  if (rawChecks === undefined) return undefined;
  if (!Array.isArray(rawChecks)) return "Plan checks must be an array";
  if (!rawChecks.length) return undefined;
  if (!Array.isArray(steps)) return "Plan operations must be an array";
  const index = indexSteps(steps);
  const ids = new Set<string>();
  for (let i = 0; i < rawChecks.length; i++) {
    const problem = singleCheckProblem(rawChecks[i], i, index, ids);
    if (problem) return problem;
  }
  return undefined;
}

/** Why a plan's `checks` cannot be executed, if any check is structurally malformed or invalid. */
export function planCheckProblem(plan: Pick<JourneyPlan, "operations" | "checks">): string | undefined {
  return stepCheckProblem(plan.operations, plan.checks);
}

/** Detach and deeply freeze a compiled plan as strict JSON data before it crosses into execution. */
export function immutableJourneyPlan<T extends JourneyPlan>(plan: T): T {
  return immutableSnapshot(plan) as T;
}

/**
 * The selected input for an interactive transition: the input mode, chosen modality, and the
 * satisfied InputModalityProfile (when required by the interaction) and/or the declared
 * TransitionMaterialization to perform. Canonical authorization ensures at least one of
 * `inputModalityProfile` or `materialization` is present.
 */
export type InputModalityDecision = Readonly<{
  inputModeId: string;
  modality: ResolvedInputModality;
  inputModalityProfile?: ResolvedInputModalityProfile;
  /**
   * Declared TransitionMaterialization to perform through `modality`. Absent only when the
   * modality selector allows unmaterialized transitions, or for producer text entry without focus moves.
   */
  materialization?: ResolvedTransitionMaterialization;
  /**
   * What the run may continue with, in this order, when the selected way fails. Present, even when empty,
   * when the caller can continue, so that the executor then reports what it observed of a failed attempt.
   */
  fallbacks?: readonly ResolvedTransitionMaterialization[];
}>;

/** The modality a movement is taken through, and those it may go on through after that failed. */
export type MovementModalities = Readonly<{ canonical: string; fallbacks: readonly string[] }>;
