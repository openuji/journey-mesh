/**
 * What `journey-mesh materialise` passes between its parts: the model resolves a path, an executor's provider
 * derives how a user is meant to take each of its movements, and the model writes that as a document of its own.
 */
import type {
  EntryTarget, JourneyPlanSource, MemberRecognition, MovementModalities, PlanCheck, RequiredMovement, ResolvedAccessibleLocator, ResolvedPathStep, SelectionRecognition
} from "@journey-mesh/execution-model";
export type { MemberRecognition, MovementModalities, RequiredMovement, ResolvedPathStep, SelectionRecognition };
export type ResolvedStep = ResolvedPathStep;

/**
 * Where a path stops for lack of concrete information, and what to read there. The page named by `target` is opened as a
 * step would, and `recognition` is what its executor is asked to recognize. A gap is either the members of a collection or
 * the entry that a selector selects, which is read as a `selection`.
 */
export type PathFrontier = Readonly<{ target: EntryTarget }> & (Readonly<{ recognition: MemberRecognition }> | Readonly<{ selection: SelectionRecognition }>);

/**
 * The path of a journey item, before anything says how its movements are performed. A path with a `frontier` is a prefix:
 * what follows depends on information that only the page can give. `acquired` is what was read while the path was
 * resolved, in order: it is opaque to the host, which gives it back to have the same path resolved again offline.
 */
export type ResolvedPath = Readonly<{
  id: string; source?: JourneyPlanSource; steps: readonly ResolvedPathStep[]; checks?: readonly PlanCheck[];
  frontier?: PathFrontier; acquired?: unknown;
}>;

/**
 * A locator the model already declares, or the features of one it does not. Where `within` is given, it finds what it
 * names inside those members, outermost first: the same control in another member is not it.
 */
export type DerivedLocator = (
  | Readonly<{ declared: string }>
  | Readonly<{ role: string; accessibleName?: string; features: Readonly<Record<string, string>> }>
) & Readonly<{ within?: readonly ResolvedAccessibleLocator[] }>;

export type DerivedStep =
  | Readonly<{ kind: "move"; moveKindId: string; locator?: DerivedLocator }>
  | Readonly<{ kind: "activation"; locator?: DerivedLocator }>
  /** The shortcut that the object `locator` finds exposes. `extensions` are Core extensions of the step, which only an executor interprets. */
  | Readonly<{ kind: "shortcut"; locator: DerivedLocator; extensions?: Readonly<Record<string, unknown>> }>;

/** One derived way of taking a movement. */
export type DerivedMaterialisation = Readonly<{
  label: string;
  modalityId: string;
  /** Where the user is expected to start. Omitted for the start of a document, and where it makes no difference. */
  start?: DerivedLocator;
  steps: readonly DerivedStep[];
}>;

/** The intended way of taking a movement, and others to go on with after it failed. */
export type DerivedWays = Readonly<{ canonical: DerivedMaterialisation; fallbacks: readonly DerivedMaterialisation[] }>;

/** `source` is the document of the journey item the movement belongs to. */
export type MaterialisedMovement = Readonly<{ source: string; movement: RequiredMovement; ways: DerivedWays }>;

/** Input to `ModelMaterialisation.complete`: derived ways, or an explicitly supported producer-performed modality. */
export type MovementCompletion =
  | MaterialisedMovement
  | Readonly<{ source: string; movement: RequiredMovement; producerModalityId: string }>;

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

/** One member of a collection as the page shows it: how it is found among the others, and which qualifiers it matches. */
export type RecognizedMember = Readonly<{ locator: DerivedLocator; matches: Readonly<Record<string, boolean>> }>;

/**
 * The members of one collection in the order the page shows them. `complete` says that no other member exists in it.
 * `arrival` is asked for with `MemberRecognition.arrival`: the member a user is meant to start at, and the one that
 * holds focus, as indices into `members`. They are two different things, and neither is derived from the other.
 */
export type RecognizedMembers = Readonly<{
  members: readonly RecognizedMember[];
  complete: boolean;
  arrival?: Readonly<{ intended: number; focused?: number }>;
}>;

/** The value an object declares for the entry that a selector selects, as the page shows it. What it means is for the model's EntryBindings to say. */
export type RecognizedSelection = Readonly<{ value: string }>;

/** Why nothing was recognized. Never absence: a page that could not be read says nothing of its members. */
export type Unrecognized = Readonly<{ unrecognized: string }>;

/**
 * Where a resolution stopped: the steps it resolved since the stop before, which come before what is read, and the
 * frontier to read at. What was handed over is never resolved again.
 */
export type PathStop = Readonly<{ source?: JourneyPlanSource; steps: readonly ResolvedPathStep[]; frontier: PathFrontier }>;

/**
 * Reads what a path lacks where it stopped. The steps of the stop have to be performed first, and resolution goes on with
 * what is returned. It rejects where nothing could be recognized.
 */
export type Acquire = (stop: PathStop) => Promise<RecognizedMembers | RecognizedSelection>;

/** What names a member among its siblings: the locator the model declares for it, or else its accessible name. */
export const memberName = (locator: DerivedLocator): string => "declared" in locator ? locator.declared : locator.accessibleName ?? "";

/** Derives how movements are taken on the page of the executor session it was created with. */
export type MaterialisationProvider = Readonly<{
  /** The modalities it can take `movement` through. Which of them are used is for the input mode to choose. */
  modalitiesFor(movement: RequiredMovement): readonly string[];
  /** Reads the page and sends no input. Rejects with a MaterialisationError when the intended way is not known. */
  derive(movement: RequiredMovement, modalities: MovementModalities): Promise<DerivedMovement>;
  /** After the derived ways of `movement` failed: explore for one through `modalityId`, from where the user is and back to there. */
  search(movement: RequiredMovement, modalityId: string): Promise<FoundWay>;
  /** Reads the page `target` opens and sends no input: the members `recognition` asks for. Never taken for absence unless `complete`. */
  recognize(target: EntryTarget, recognition: MemberRecognition): Promise<RecognizedMembers | Unrecognized>;
  /** Reads the page `target` opens and sends no input: the value that the object of `selection` declares for the entry it selects. */
  recognizeSelection(target: EntryTarget, selection: SelectionRecognition): Promise<RecognizedSelection | Unrecognized>;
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
