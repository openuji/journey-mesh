import type { JourneyObserverOutput } from "@journey-mesh/core";
import type { InputModalityDecision, JourneyPlan, JourneyPlanOperation, JourneyStep, RequiredMovement, TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { JourneyExecutor, JourneyEnvironment, JourneyInputMode, RunResult } from "@journey-mesh/runner";
import type { JourneyArtifactStore } from "./artifacts.js";
import type { Integrated, MaterialisationInputs, MaterialisationProvider, MaterialisedMovement, MovementCompletion, PathFrontier, RecognizedMembers, RecognizedSelection, ResolvedPath } from "./materialisation.js";
import type { ObservationPublisher, RuntimeObserver } from "./runtime-observations.js";

/** The mode the host is preparing or running in. */
export type JourneyRunMode = "test" | "manual" | "materialise";

/**
 * A named compatibility contract between plugins. Preflight checks `id` equality;
 * a contract may optionally supply `parse()` to validate values or capabilities at runtime.
 */
export type Contract<T> = Readonly<{ id: string; readonly __type?: T; parse?(value: unknown): T }>;
export function contract<T>(id: string, parse?: (value: unknown) => T): Contract<T> {
  if (typeof id !== "string" || !id.trim()) throw new Error("Contract id must be a nonempty string");
  if (parse !== undefined && typeof parse !== "function") throw new Error(`Contract ${id} parse must be a function`);
  return Object.freeze(parse ? { id, parse } : { id });
}

/** Configuration-only context. Parsing cannot write evidence or access runtime inputs. */
export type JourneyConfigContext = {
  readonly configPath: string;
  readonly testId: string;
  /** Executable operations projected from the authoritative ordered path, preserving sequence, segment and provenance. */
  readonly operations: readonly JourneyPlanOperation[];
  /** Unresolved interaction requirements projected from the same ordered path; empty in normal `test` execution. */
  readonly requirements: readonly RequiredMovement[];
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `materialise` during `journey-mesh materialise`; `manual` during a manual walkthrough; `test` otherwise. */
  readonly mode?: JourneyRunMode;
  resolvePath(path: string): string;
  resolveOperation(reference: string): JourneyPlanOperation;
};

/** Reconstruct the authoritative ordered path from its executable-operation and requirement projections. */
export function contextSteps(context: Pick<JourneyConfigContext, "operations"> & Partial<Pick<JourneyConfigContext, "requirements">>): readonly JourneyStep[] {
  return Object.freeze([...context.operations, ...(context.requirements ?? [])].sort((a, b) => a.sequence - b.sequence));
}

/** Runtime ports belong to the component being constructed, never to input lookup. */
export type JourneyPluginContext = JourneyConfigContext & {
  readonly artifacts: JourneyArtifactStore;
  /** The single publishing channel for runtime observations, under this component's host-assigned source. */
  readonly observations: ObservationPublisher;
  /** Stable component identity within a configuration. */
  readonly componentId: string;
};
export type InputDeclarations = {
  readonly inputs?: Readonly<Record<string, Contract<unknown>>>;
  readonly optionalInputs?: Readonly<Record<string, Contract<unknown>>>;
};
type ContractValue<C> = C extends Contract<infer T> ? T : never;
export type ResolvedInputs<R extends Record<string, Contract<unknown>> = Record<string, Contract<unknown>>, O extends Record<string, Contract<unknown>> = {}> =
  Readonly<{ [K in keyof R]: ContractValue<R[K]> } & { [K in keyof O]?: ContractValue<O[K]> }>;
export type InputMetadata = Readonly<{ names: readonly string[] }>;
export type ServiceDependencies<I = ResolvedInputs> = Readonly<{ inputs: I }>;

/** Runtime values for graph consumers. Only provenance is persisted in the run record. */
export type ServiceBinding = Readonly<{
  outputs: Readonly<Record<string, unknown>>;
  provenance?: unknown;
  /** Public connection details explicitly selected for an interactive walkthrough. */
  access?: readonly string[];
}>;
export type ServiceAcquisition = ServiceBinding & Readonly<{ release(): Promise<void> }>;
export type ServiceRequest = Readonly<{ signal?: AbortSignal; cleanupTimeoutMs?: number }>;
export type BindingService = Readonly<{ name: string; resolve(input: ServiceRequest): Promise<ServiceBinding> }>;
export type ManagedService = Readonly<{ name: string; acquire(input: ServiceRequest): Promise<ServiceAcquisition> }>;
export type JourneyService = BindingService | ManagedService;

/** A snapshot of the model document behind a journey source (e.g. format `journey-map`), recorded with the run. */
export type JourneyModelView = Readonly<{ format: string; document: unknown }>;

/**
 * A journey item's resolver: the model's name for the component that proposes its paths, and that component's named
 * policies by slot and structured options. The selected resolver validates them; the host forwards them unchanged.
 */
export type ResolverSelection = Readonly<{ use: string; policies?: Readonly<Record<string, string>>; options?: Readonly<Record<string, unknown>> }>;
/** What a journey item asks of compilation besides its source and selection. */
export type ModelCompileRequest = Readonly<{
  resolver?: ResolverSelection;
  checks?: readonly string[];
  /** Configured test identifier when compiled as part of a suite; optional for standalone callers. */
  testId?: string;
  /** Configured journey item identifier within the test; optional for standalone callers. */
  segment?: string;
  /** The text of a document that `ModelMaterialisation.write` returned: the only materializations to plan with. */
  materialisation?: string;
  /**
   * The IDs of the materializations in that document that this journey item performs, as the document's record names
   * them for its operations in every input mode. Each is planned with and no other is read; omitted, all are.
   */
  ways?: readonly string[];
  /**
   * What the model was given of the application's concrete members, as `ModelMaterialisation.integrate` returned it. The
   * model resolves and plans with it and never reads an application.
   */
  representation?: unknown;
}>;

/** How a model takes ways of performing its movements that were derived outside its authored documents. */
export type ModelMaterialisation = Readonly<{
  /** Changes whenever the same document can give another path. */
  version: string;
  /**
   * What `compile` plans, with each movement that takes user interaction still open. Where concrete information is
   * missing it stops at a frontier. `previous` is the `history` of the path before it, which this one has to continue.
   */
  resolvePath(source: string, selection: string, request?: ModelCompileRequest, previous?: unknown): Promise<ResolvedPath>;
  /**
   * `representation` with what was recognized at `frontier`. It adds and never redefines: what disagrees with what the
   * representation holds already is refused, so that nothing depends on it.
   */
  integrate(source: string, frontier: PathFrontier, recognized: RecognizedMembers | RecognizedSelection, representation: unknown): Promise<Integrated>;
  /** The operation of the plan that `compile` returns for a document with these ways, or for producer text entry needing no steps. */
  complete(materialised: MovementCompletion): Promise<TransitionPlanOperation>;
  /** One document with every way derived for a test. Fails when two intended ways differ but the model cannot tell them apart. */
  write(testId: string, materialised: readonly MaterialisedMovement[]): Promise<string>;
  /** Identifies the content of `source` and of everything it imports. */
  digest(source: string): Promise<string>;
}>;

export type JourneyModelCompiler = {
  compile(source: string, selection: string, request?: ModelCompileRequest): Promise<JourneyPlan>;
  resolveOperation<S extends JourneyStep = JourneyPlanOperation>(plan: Readonly<{ id: string; operations: readonly S[] }>, selector: string): S;
  /** The model document behind `source`, if the model has one, so consumers need no model sources. Read-only; called during preparation. */
  view?(source: string): Promise<JourneyModelView | undefined>;
  /** Omitted by a model that cannot plan with derived materialisations. */
  readonly materialisation?: ModelMaterialisation;
};

export type JourneyObserverComponent<O = unknown> = {
  observer: O;
  output(input: { result: RunResult }): JourneyObserverOutput | Promise<JourneyObserverOutput>;
};

export type ExecutorDependencies<C = unknown, O = unknown, I = ResolvedInputs> = Readonly<{ client?: C; observers: readonly O[]; inputs: I }>;

/**
 * `parse` validates raw options into settings; `create` builds the component from them.
 * Parsing and operation validation run before startup. Construction is resource-free and receives resolved inputs only at runtime.
 */
type Plugin<K extends string, S, T, D = undefined> = {
  readonly kind: K;
  parse(options: Record<string, unknown>, context: JourneyConfigContext, metadata?: InputMetadata): S | Promise<S>;
  create: D extends undefined ? (settings: S, context: JourneyPluginContext) => T | Promise<T> : (settings: S, context: JourneyPluginContext, dependencies: D) => T | Promise<T>;
};

/** How an executor derives the ways of taking movements, for `journey-mesh materialise` only. */
export type ExecutorMaterialisation<S = unknown, C = unknown, O = unknown, I = ResolvedInputs> = Readonly<{
  inputs(settings: S): MaterialisationInputs;
  /** The executor that a test run uses, and a provider for its live session. Executor observers are not attached. */
  create(settings: S, context: JourneyPluginContext, dependencies: ExecutorDependencies<C, O, I>): Promise<MaterialisingExecutor> | MaterialisingExecutor;
}>;
export type MaterialisingExecutor = Readonly<{ executor: JourneyExecutor; provider: MaterialisationProvider }>;

/** One canonical transition decision chosen by an applicable input mode during preflight. */
export type TransitionSelection = Readonly<{
  operation: TransitionPlanOperation;
  decision: InputModalityDecision;
}>;

export type ExecutorPlugin<S = unknown, C = unknown, O = unknown, I = ResolvedInputs> = Plugin<"executor", S, JourneyExecutor, ExecutorDependencies<C, O, I>> & InputDeclarations & {
  /** The observation contract this executor publishes; its executor observers must declare the same one. */
  readonly observationContract: Contract<O>;
  /**
   * Preflight validation of owned operations and applicable input-mode selections before any
   * service or session starts. `context.operations` is an immutable plugin-context snapshot;
   * validate each selection by structure/value rather than assuming reference equality with
   * `context.operations`.
   */
  validateOperations?(
    settings: S,
    context: JourneyConfigContext,
    dependencies: Readonly<{ client?: C; selections?: readonly TransitionSelection[] }>
  ): void;
  /** Clients must declare the same contract; omitted when the executor needs no client. */
  readonly clientContract?: Contract<C>;
  /** Omitted by executors that cannot derive materialisations; a test with a `materialisation` path is refused on them. */
  readonly materialisation?: ExecutorMaterialisation<S, C, O, I>;
};
/**
 * What a component's settings say about the objects that users meet: which there are, what they are called and in which
 * order they come. `{}` when nothing does. It is read to notice that a generated materialisation is outdated, and only
 * digests of it are stored. Omitted, a test with a `materialisation` path is refused (fail closed).
 */
type StructureInputs<S> = { structureInputs?(settings: S): unknown };
export type ClientPlugin<S = unknown, C = unknown> = Plugin<"client", S, C> & StructureInputs<S> & { readonly clientContract: Contract<C> };
/** Attached to an executor; implements the observation contract that executor publishes. */
export type ExecutorObserverPlugin<S = unknown, O = unknown> = Plugin<"executor-observer", S, JourneyObserverComponent<O>> & {
  readonly observationContract: Contract<O>;
  /** Plan check kinds this observer verifies for the parsed settings. Omitted means none (fail closed). */
  verifiedChecks?(settings: S): Iterable<string>;
};
export type RuntimeObserverPlugin<S = unknown> = Plugin<"runtime-observer", S, RuntimeObserver>;
/** A model's extensions by configured id, each implementing the extension contract the model declares. */
export type ModelDependencies<E = unknown> = Readonly<{ extensions: Readonly<Record<string, E>> }>;
export type ModelPlugin<S = unknown, E = unknown> = Plugin<"model", S, JourneyModelCompiler, ModelDependencies<E>> & {
  /** The contract its extensions implement; a model without one takes no extensions. */
  readonly extensionContract?: Contract<E>;
};
/** Adds to a model what the model's extension contract defines, such as resolvers and check providers; it implements that contract. */
export type ModelExtensionPlugin<S = unknown, E = unknown> = Plugin<"model-extension", S, E> & { readonly extensionContract: Contract<E> };
/**
 * Selects model-defined input modalities and declared materializations for transitions.
 * Selectors must be pure and deterministic; the host constructs fresh instances per input mode assignment.
 */
export type ModalitySelectorPlugin<S = unknown> = Plugin<"modality-selector", S, JourneyInputMode>;
export type EnvironmentPlugin<S = unknown, I = ResolvedInputs> = Plugin<"environment", S, JourneyEnvironment, ServiceDependencies<I>> & InputDeclarations & StructureInputs<S> & {
  /** Modeled effect IDs this environment verifies for the parsed settings. Omitted means none (fail closed). */
  verifiedEffects?(settings: S): Iterable<string>;
};
export type ServicePlugin<S = unknown, I = ResolvedInputs> = Plugin<"service", S, JourneyService, ServiceDependencies<I>> & InputDeclarations & StructureInputs<S> & {
  readonly outputs?: Readonly<Record<string, Contract<unknown>>>;
};

/** What a module exports as `journeyMeshPlugin`. */
export type JourneyMeshPlugin = ExecutorPlugin | ClientPlugin | ExecutorObserverPlugin | RuntimeObserverPlugin | ModelPlugin | ModelExtensionPlugin | ModalitySelectorPlugin | EnvironmentPlugin | ServicePlugin;
export type JourneyPluginKind = JourneyMeshPlugin["kind"];
export type PluginOfKind<K extends JourneyPluginKind> = Extract<JourneyMeshPlugin, { kind: K }>;

type Contracts = Record<string, Contract<unknown>>;
type DeclaredInputs<R extends Contracts, O extends Contracts> = { readonly inputs?: R; readonly optionalInputs?: O };
export const defineExecutorPlugin = <S, C = unknown, Observer = unknown, R extends Contracts = {}, O extends Contracts = {}>(
  plugin: Omit<ExecutorPlugin<S, C, Observer, ResolvedInputs<R, O>>, "inputs" | "optionalInputs"> & DeclaredInputs<R, O>
) => plugin;
export const defineClientPlugin = <S, C>(plugin: ClientPlugin<S, C>) => plugin;
export const defineExecutorObserverPlugin = <S, O>(plugin: ExecutorObserverPlugin<S, O>) => plugin;
export const defineRuntimeObserverPlugin = <S>(plugin: RuntimeObserverPlugin<S>) => plugin;
export const defineModelPlugin = <S, E = unknown>(plugin: ModelPlugin<S, E>) => plugin;
export const defineModelExtensionPlugin = <S, E>(plugin: ModelExtensionPlugin<S, E>) => plugin;
export const defineModalitySelectorPlugin = <S>(plugin: ModalitySelectorPlugin<S>) => plugin;
export const defineEnvironmentPlugin = <S, R extends Contracts = {}, O extends Contracts = {}>(plugin: Omit<EnvironmentPlugin<S, ResolvedInputs<R, O>>, "inputs" | "optionalInputs"> & DeclaredInputs<R, O>) => plugin;
export const defineServicePlugin = <S, R extends Contracts = {}, O extends Contracts = {}>(
  plugin: Omit<ServicePlugin<S, ResolvedInputs<R, O>>, "inputs" | "optionalInputs"> & DeclaredInputs<R, O>
) => plugin;
