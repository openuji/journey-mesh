/**
 * What `journey-mesh materialise` passes between its parts: the model resolves a path, an executor's provider
 * derives how a user is meant to take each of its movements, and the model writes that as a document of its own.
 */
import type {
  JourneyPlanOperation, JourneyPlanSource, MovementModalities, PlanCheck, ResolvedStateObservationTarget, TransitionInputInteraction, TransitionPlanOperation
} from "@journey-mesh/execution-model";
export type { MovementModalities };

/** A movement that takes user interaction. Nothing says yet how it is performed. */
export type RequiredMovement = Readonly<{
  kind: "required-movement";
  /** The transition as a plan performs it, with no materialization to perform it through. */
  operation: TransitionPlanOperation & Readonly<{ interaction: TransitionInputInteraction }>;
  /** The direction an AdjacentTransition is crossed in. */
  direction?: "forward" | "backward";
  /** The active States the movement is taken from. */
  sourceStates: readonly string[];
  /** How the State it leads to is observed, when it leads to one. */
  destination?: ResolvedStateObservationTarget;
}>;

export type ResolvedStep = Exclude<JourneyPlanOperation, TransitionPlanOperation> | RequiredMovement;

/** The path of a journey item, before anything says how its movements are performed. */
export type ResolvedPath = Readonly<{ id: string; source?: JourneyPlanSource; steps: readonly ResolvedStep[]; checks?: readonly PlanCheck[] }>;

/** The operation of a step, as far as it is known. */
export const operationOf = (step: ResolvedStep): JourneyPlanOperation => step.kind === "required-movement" ? step.operation : step;

/** A locator the model already declares, or the features of one it does not. */
export type DerivedLocator =
  | Readonly<{ declared: string }>
  | Readonly<{ role: string; accessibleName?: string; features: Readonly<Record<string, string>> }>;

export type DerivedStep =
  | Readonly<{ kind: "move"; moveKindId: string; locator?: DerivedLocator }>
  | Readonly<{ kind: "activation"; locator?: DerivedLocator }>;

/** One derived way of taking a movement. */
export type DerivedMaterialisation = Readonly<{
  label: string;
  modalityId: string;
  /** Where the user is expected to start. Omitted for the start of a document, and where it makes no difference. */
  start?: DerivedLocator;
  /** Concrete source endpoint representation when scoped to a concrete movement endpoint. */
  source?: DerivedLocator;
  /** Concrete destination endpoint representation when scoped to a concrete movement endpoint. */
  destination?: DerivedLocator;
  steps: readonly DerivedStep[];
}>;

/** The intended way of taking a movement, and others to go on with after it failed. */
export type DerivedWays = Readonly<{ canonical: DerivedMaterialisation; fallbacks: readonly DerivedMaterialisation[] }>;

/** `source` is the document of the journey item the movement belongs to. */
export type MaterialisedMovement = Readonly<{ source: string; movement: RequiredMovement; ways: DerivedWays }>;

/** Why nothing can be derived for a movement. A derived way that is performed and fails is a result, not one of these. */
export type MaterialisationFailure = Readonly<{
  /**
   * `recognition`: the page could not be read, or an object on it not identified. `unresolved-structure`: the movement
   * needs a structure that is not there. `unknown-intent`: the policy cannot say what is intended.
   * `unsupported-interaction`: no permitted modality or key performs it. `unreachable-destination`: no way that was
   * derived led on.
   */
  kind: "recognition" | "unresolved-structure" | "unknown-intent" | "unsupported-interaction" | "unreachable-destination";
  message: string;
}>;

export class MaterialisationError extends Error {
  override readonly name = "MaterialisationError";
  constructor(readonly failure: MaterialisationFailure, options?: ErrorOptions) { super(failure.message, options); }
}

export type DerivedMovement = Readonly<{
  /** Absent when the user is expected to be at the object already and the modality needs no steps, as for typing into a field. */
  ways?: DerivedWays;
  /** Where the policy expects the user, and where the user was observed. For people only; nothing is decided by them. */
  expectedStart: string;
  actualPosition: string;
}>;

/** What a bounded search for another way gave, or why it gave none. */
export type FoundWay = Readonly<{ found: DerivedMaterialisation }> | Readonly<{ none: string }>;

/** Derives how movements are taken on the page of the executor session it was created with. */
export type MaterialisationProvider = Readonly<{
  /** The modalities it can take `movement` through. Which of them are used is for the input mode to choose. */
  modalitiesFor(movement: RequiredMovement): readonly string[];
  /** Reads the page and sends no input. Rejects with a MaterialisationError when the intended way is not known. */
  derive(movement: RequiredMovement, modalities: MovementModalities): Promise<DerivedMovement>;
  /** After the derived ways of `movement` failed: explore for one through `modalityId`, from where the user is and back to there. */
  search(movement: RequiredMovement, modalityId: string): Promise<FoundWay>;
  /** Settings that applied to nothing in the sessions so far. Tests share an executor, so this is reported and never fails. */
  unusedOptions(): readonly string[];
}>;

/** What decides the derived steps besides the model and the page. */
export type MaterialisationInputs = Readonly<{
  /** Recorded with a document as it is. */
  policy: Readonly<{ name: string; version: string; options: unknown }>;
  /** Recorded as one digest for each name. */
  platform: Readonly<Record<string, unknown>>;
}>;
