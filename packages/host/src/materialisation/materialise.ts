import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  MaterialisationError, memberName, type DerivedWays, type MaterialisationFailure, type MaterialisationProvider,
  type MaterialisingExecutor, type ModelMaterialisation, type MovementModalities, type PathFrontier, type RecognizedMembers, type RecognizedSelection,
  type RequiredMovement, type ResolvedPath, type ResolvedPathStep
} from "@journey-mesh/plugin";
import { serviceFilesPrefix, testFilesPrefix } from "@journey-mesh/run-record";
import type { RunWorkspace } from "@journey-mesh/run-record/node";
import {
  createFunctionalBudget, declaredMovementModalities, errorToJourneyRunError, routedExecutor, selectDeclaredDecision, TransitionAttemptError, withJourneySession,
  type EntryTarget, type FunctionalBudget, type InputModalityDecision, type JourneyEnvironment,
  type JourneyRunError, type JourneySession, type JourneySessionContext, type ResourceDisposition, type TransitionPlanOperation
} from "@journey-mesh/runner";
import {
  assembleMaterialisingTest, loadBoundTest, loadSuiteModel, requireExecutorMaterialisation,
  testTimeoutMs, validateExecutors, type ExecutorRecipe, type PreparedFixtures, type TestContextBase
} from "../assemble.js";
import { compileRequest, compileTest, composedFrontier, composedSteps, resolveTest, segmentOf, sourceOf, type OpenMovement, type ResolvedTest } from "../compile.js";
import { asConfigError, JourneyConfigError } from "../config/errors.js";
import { loadSuiteConfig, type LoadedSuiteConfig } from "../config/load.js";
import type { JourneyItemConfig, TestConfig } from "../config/schema.js";
import type { ServiceValues } from "../inputs.js";
import { pluginLoader, type ComponentOf, type PluginLoader } from "../plugins/loader.js";
import { defaultOnCleanupError, ServiceUsage, startServices, unknownDispositionMessage, withServiceWorkspace, type LoadedService } from "../services.js";
import { selectTests, type RunSuiteOptions } from "../suite.js";
import { documentPath, inputModeFingerprints, requireOwnTarget, testFingerprints, type Fingerprint } from "./compatibility.js";
import { newRecord, offeredIn, pathOf, publication, waysOf, type MaterialisationRecord, type MaterialisedOperation, type RecordedPath } from "./record.js";

export type MaterialiseOptions = Pick<RunSuiteOptions, "test" | "materialisation" | "env" | "signal" | "onCleanupError">;

/** An intended way that did not work while it was prepared. The document declares it all the same. */
export type CanonicalFailure = Readonly<{ inputMode: string; transition: string; message: string; continuedWith: string }>;
export type MaterialisedTest = Readonly<{ id: string; path: string }> & (
  | Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>
);
export type MaterialisedSuite = Readonly<{ tests: readonly MaterialisedTest[]; /** What went wrong outside the tests. */ errors: readonly JourneyRunError[] }>;

/** A test loaded and validated against its resolved semantic path for `journey-mesh materialise`. */
export type OpenTest = ResolvedTest & Readonly<{
  test: TestConfig; loaded: LoadedSuiteConfig; model: ModelMaterialisation;
  fixtures: PreparedFixtures; executors: readonly ExecutorRecipe[]; services: readonly LoadedService[]; context: TestContextBase;
}>;

/** Load a test against its resolved path (no `CompiledTest` or `JourneyPlan`) for materialisation. */
export async function openTest(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: ComponentOf<"model">, serviceCache?: Map<string, LoadedService>
): Promise<OpenTest> {
  await requireExecutorMaterialisation(test, loaded, plugins);
  const resolved = await resolveTest(test, compiler, loaded.path, loaded.env);
  const bound = await loadBoundTest(test, resolved, loaded, plugins, "materialise", serviceCache);
  return Object.freeze({ ...resolved, ...bound, executors: validateExecutors(bound.executors, resolved, []), test, loaded, model: compiler.materialisation! });
}

type Candidate = Readonly<{ open: OpenTest; path: string; fingerprints: readonly Fingerprint[] }>;
type Runtime = Readonly<{ compiler: ComponentOf<"model">; workspace: RunWorkspace; usage: ServiceUsage; values: ServiceValues; signal?: AbortSignal; onCleanupError(error: unknown): void }>;
type PreparedMovement = OpenMovement & Pick<MaterialisedOperation, "expectedStart" | "actualPosition" | "result"> & Readonly<{ operation: TransitionPlanOperation; ways?: DerivedWays }>;
/** What one input mode prepared: its movements, and what was read of the application for each journey item. */
type PreparedInputMode = Readonly<{ id: string; movements: readonly PreparedMovement[]; acquisitions: ReadonlyMap<string, unknown> }>;
type DecidedOperation = Readonly<{ operation: TransitionPlanOperation; decision: InputModalityDecision }>;
type DerivationInput = Readonly<{
  open: OpenTest; context: JourneySessionContext; providerOf(step: EntryTarget): MaterialisationProvider;
}>;

/**
 * Generate the document of each selected test that has a `materialisation` path. Every test passes preflight before a
 * service starts, and each is published on its own: one that fails leaves its previous document as it was.
 */
export async function materialiseSuite(path: string, options: MaterialiseOptions = {}): Promise<MaterialisedSuite> {
  const { loaded, compiler, candidates } = await prepareMaterialisation(path, options);
  const { signal, onCleanupError = defaultOnCleanupError } = options;
  const services = [...new Map(candidates.flatMap(({ open }) => open.services.map((service) => [service.key, service]))).values()];
  const tests = new Map<string, MaterialisedTest>();
  return withServiceWorkspace(loaded, { signal, onCleanupError, onLateCompensationError: ({ error }) => onCleanupError(error) }, async (workspace, scope, usage) => {
    const values = await startServices(scope, services, { loaded, signal, usage, store: (key) => workspace.evidenceStore(serviceFilesPrefix(key)) });
    for (const candidate of candidates) {
      signal?.throwIfAborted();
      const { id } = candidate.open.test;
      const { outcome, resourceDisposition } = await materialiseTest(candidate, { compiler, workspace, usage, values, signal, onCleanupError });
      tests.set(id, { id, path: candidate.path, ...outcome });
      if (resourceDisposition.kind === "unknown") throw new Error(unknownDispositionMessage("", id));
    }
  }, (errors) => Object.freeze({
    errors,
    tests: candidates.map(({ open: { test: { id } }, path: target }) => tests.get(id) ?? { id, path: target, kind: "failed" as const, error: errors[0]! })
  }));
}

async function prepareMaterialisation(configPath: string, options: MaterialiseOptions) {
  const loaded = await loadSuiteConfig(configPath, options.env);
  const selected = selectTests(loaded, options).filter((test) => test.materialisation !== undefined);
  if (!selected.length) throw new JourneyConfigError(options.test === undefined ? "No test names a materialisation to generate" : `Test ${options.test} names no materialisation to generate`, { testId: options.test });
  const testIds = selected.map((test) => test.id);
  let testId: string | undefined;
  try {
    const plugins = pluginLoader(loaded.path, loaded.env);
    const compiler = await loadSuiteModel(loaded, plugins, "materialise");
    const serviceCache = new Map<string, LoadedService>();
    const candidates: Candidate[] = [];
    for (const test of selected) {
      testId = test.id;
      const open = await openTest(test, loaded, plugins, compiler, serviceCache);
      if (!open.fixtures.applicable.length) throw new Error(`Test ${test.id} has no applicable input mode`);
      const unsupportedMode = open.fixtures.applicable.find((mode) => !mode.selectModalities);
      if (unsupportedMode) throw new Error(`Test ${test.id}: input mode ${unsupportedMode.id} cannot select modalities for materialisation`);
      const path = documentPath(test.materialisation!, loaded);
      await requireOwnTarget(path, test.id);
      candidates.push({ open, path, fingerprints: await testFingerprints(open) });
    }
    return { loaded, compiler, candidates };
  } catch (error) { throw asConfigError(error, { testId, testIds }); }
}

async function materialiseTest(candidate: Candidate, runtime: Runtime): Promise<Readonly<{
  outcome: Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }> | Readonly<{ kind: "failed"; error: JourneyRunError }>;
  resourceDisposition: ResourceDisposition;
}>> {
  const { test, loaded } = candidate.open;
  const budget = createFunctionalBudget({ timeoutMs: testTimeoutMs(test, loaded), label: `Materialisation of test ${test.id}`, externalSignal: runtime.signal });
  let resourceDisposition: ResourceDisposition = { kind: "released" };
  try {
    const prefix = testFilesPrefix(test.id);
    const { executors, environment } = await assembleMaterialisingTest(candidate.open, {
      ...runtime, createStore: (componentPath) => runtime.workspace.evidenceStore(`${prefix}/${componentPath}`)
    });
    const prepared: PreparedInputMode[] = [];
    for (const { id } of candidate.open.fixtures.applicable) {
      const settled = await deriveInputMode(candidate.open, id, executors, environment, budget, runtime);
      resourceDisposition = settled.resourceDisposition;
      if (settled.outcome.kind === "failed") return { outcome: settled.outcome, resourceDisposition };
      prepared.push({ id, ...settled.value! });
    }
    const { document, record } = await generate(candidate, prepared, runtime.compiler);
    for (const write of publication(candidate.path, document, record)) await write();
    const unusedOptions = [...executors.values()].flatMap(({ provider }) => provider.unusedOptions());
    return { outcome: { kind: "materialised", failures: prepared.flatMap(canonicalFailures), unusedOptions }, resourceDisposition };
  } catch (error) { return { outcome: { kind: "failed", error: errorToJourneyRunError(error) }, resourceDisposition }; }
  finally { budget.stop(); }
}

function deriveInputMode(
  open: OpenTest, inputModeId: string, executors: ReadonlyMap<string, MaterialisingExecutor>, environment: JourneyEnvironment | undefined,
  { signal, withoutBudget }: FunctionalBudget, { onCleanupError }: Runtime
) {
  const executorOf = (step: EntryTarget) => executors.get(segmentOf(open, step).executor)!;
  const context: JourneySessionContext = { runId: randomUUID(), executionId: inputModeId, inputMode: open.fixtures.applicable.find(({ id }) => id === inputModeId)!, signal };
  return withJourneySession({
    executor: routedExecutor((step) => executorOf(step).executor, [...executors.values()].map(({ executor }) => executor)),
    context, environment, withoutBudget, cleanupTimeoutMs: open.loaded.config.cleanupTimeoutMs, onLateCompensationError: ({ error }) => onCleanupError(error)
  }, async (session) => ({
    outcome: { kind: "passed" as const },
    ...await derivePath({ open, context, providerOf: (step) => executorOf(step).provider }, session)
  }));
}

/** What the input mode did of one journey item: what was read of the application for it, and how many steps it has. */
type DerivedItem = Readonly<{ acquired: unknown; length: number }>;

/** Every journey item in turn, and the movements prepared on the way. */
async function derivePath(input: DerivationInput, session: JourneySession): Promise<Pick<PreparedInputMode, "movements" | "acquisitions">> {
  const movements: PreparedMovement[] = [];
  const acquisitions = new Map<string, unknown>();
  let offset = 0;
  for (const item of input.open.test.journeys) {
    const derived = await deriveItem(input, session, item, offset, movements);
    if (derived.acquired !== undefined) acquisitions.set(item.id, derived.acquired);
    offset += derived.length;
  }
  return { movements, acquisitions };
}

/**
 * One journey item, resolved forward once. It performs the steps of the path as far as it goes and, where the path stops
 * for concrete information, reads that from the page for the model to go on with. No step is performed twice.
 */
async function deriveItem(input: DerivationInput, session: JourneySession, item: JourneyItemConfig, offset: number, movements: PreparedMovement[]): Promise<DerivedItem> {
  const { open, context } = input;
  const { test, loaded, model } = open;
  const source = sourceOf(item, loaded.path, loaded.env);
  const performed: ResolvedPathStep[] = [];
  const opened = new Set<string>();
  /** An entry is opened once, wherever the session is asked to be at it again. */
  const reach = async (target: EntryTarget) => {
    context.signal?.throwIfAborted();
    if (!opened.has(target.id)) await session.open(target);
    opened.add(target.id);
  };
  const perform = (step: ResolvedPathStep) => session.during(`operation ${step.id}`, async () => {
    await reach(step);
    if (step.kind === "required-movement") movements.push(await prepareMovement(input, session, { source, movement: step }));
    else await session.run(step).catch((error: unknown) => { throw afterMovement(movements.at(-1), error); });
    performed.push(step);
  });
  /** Where focus was at the last arrival, if the user is meant to be elsewhere. It is acted on once the model took what was read. */
  let mismatch: string | undefined;
  /** Performs what `path` adds to what was performed, which it has to begin with. */
  const advance = async (path: ResolvedPath): Promise<number> => {
    if (mismatch) await requireArrival(session, context, movements, mismatch);
    mismatch = undefined;
    const steps = composedSteps(item, source, loaded.path, path, offset);
    requireContinuation(item, performed, steps);
    for (const step of steps.slice(performed.length)) await perform(step);
    return steps.length;
  };
  const path = await model.resolvePath(source, item.select, compileRequest(test.id, item), async (partial) => {
    await advance(partial);
    const frontier = composedFrontier(item, source, loaded.path, partial, partial.frontier, offset);
    const recognized = await recognizeAt(input, session, item, frontier, reach);
    mismatch = arrivalMismatch(frontier, recognized);
    return recognized;
  });
  const length = await advance(path);
  return { acquired: path.acquired, length };
}

/** What the page of `frontier` shows of what the path lacks there. */
async function recognizeAt(
  { providerOf }: DerivationInput, session: JourneySession, item: JourneyItemConfig, frontier: PathFrontier, reach: (target: EntryTarget) => Promise<void>
): Promise<RecognizedMembers | RecognizedSelection> {
  const { target } = frontier;
  const recognized = await session.during(`recognition for ${target.id}`, async () => {
    await reach(target);
    const provider = providerOf(target);
    return "selection" in frontier ? provider.recognizeSelection(target, frontier.selection) : provider.recognize(target, frontier.recognition);
  });
  if ("unrecognized" in recognized) throw new MaterialisationError({ kind: "recognition", message: `Journey ${item.id}: ${recognized.unrecognized}` });
  return recognized;
}

/** Where focus is, if it is not where the user is meant to arrive: a difference to be seen, never one to be resolved by either. */
function arrivalMismatch(frontier: PathFrontier, recognized: RecognizedMembers | RecognizedSelection): string | undefined {
  if (!("recognition" in frontier && frontier.recognition.arrival && "members" in recognized)) return undefined;
  const { members, arrival } = recognized;
  if (!arrival || arrival.focused === arrival.intended) return undefined;
  const nameOf = (index: number) => members[index] && memberName(members[index].locator);
  const at = arrival.focused === undefined ? "no member holds focus" : `focus is at ${nameOf(arrival.focused)}`;
  return `${at}, but a user is meant to arrive at ${nameOf(arrival.intended)}`;
}

/**
 * A user is meant to arrive where the way that arrived there was meant to end. One who is elsewhere is a failure of the
 * movement that arrived, the last one prepared, and the gate that decides whether anything may follow any failed way
 * decides here. That movement was performed, so its attempt is uncertain: no other way is taken after it.
 */
async function requireArrival(session: JourneySession, context: JourneySessionContext, movements: PreparedMovement[], mismatch: string): Promise<void> {
  const arriving = movements.at(-1);
  if (!arriving) throw new MaterialisationError({ kind: "unreachable-destination", message: `${mismatch}, and no movement that was prepared arrived there` });
  const failure = new TransitionAttemptError(new Error(mismatch), { kind: "uncertain", reason: "the movement that arrived there was performed" });
  const continuation = await session.continueWith(arriving.operation, (await selectDeclaredDecision(arriving.operation, context))!, failure);
  if (continuation.kind !== "continued") throw failed(arriving.operation, "unreachable-destination", `the intended way did not end where a user is meant to arrive (${mismatch}), and no other led on: ${continuation.reason}`, failure);
  movements[movements.length - 1] = { ...arriving, result: { kind: "failed", message: mismatch, continuedWith: continuation.materializationId } };
}

/** A path resolved further begins with what was performed, step for step; whatever else it does comes after. */
function requireContinuation(item: JourneyItemConfig, performed: readonly ResolvedPathStep[], steps: readonly ResolvedPathStep[]): void {
  const diverged = performed.findIndex((step, index) => !isDeepStrictEqual(step, steps[index]));
  if (diverged >= 0) throw new Error(`Journey ${item.id}: resolving it with what the page showed does not continue what was performed, which diverges at ${performed[diverged]!.id}`);
}

async function prepareMovement(input: DerivationInput, session: JourneySession, open: OpenMovement): Promise<PreparedMovement> {
  const { movement } = open;
  const { open: { model }, context, providerOf } = input;
  const { inputMode } = context;
  const provider = providerOf(movement);
  const offered = provider.modalitiesFor(movement);
  if (!inputMode.selectModalities) throw new Error(`Input mode ${inputMode.id} cannot select modalities for materialisation of transition ${movement.transition.id}`);
  const modalities = declaredMovementModalities(movement, await inputMode.selectModalities(movement, offered, context), offered, inputMode.id);
  const { canonical } = modalities;
  const { ways, ...position } = await provider.derive(movement, { canonical, fallbacks: modalities.fallbacks.filter((id) => id !== canonical) });
  // Every movement crosses `model.complete` before entering `JourneySession.run`, including producer text entry without ways.
  const complete = async (payload: Readonly<{ ways: DerivedWays }> | Readonly<{ producerModalityId: string }>): Promise<DecidedOperation> => {
    const operation = await model.complete({ ...open, ...payload });
    return { operation, decision: (await selectDeclaredDecision(operation, context))! };
  };
  const first = await complete(ways ? { ways } : { producerModalityId: canonical });
  const failure = await session.run(first.operation, { ...first.decision, fallbacks: first.decision.fallbacks ?? [] }).then(() => undefined, (error: unknown) => ({ error }));
  if (!failure) return { ...open, ...position, operation: first.operation, ...(ways ? { ways } : {}), result: { kind: "performed" } };
  const { message } = errorToJourneyRunError(failure.error);
  const unreachable = (reason: string) => failed(movement, "unreachable-destination", `the intended way failed (${message}), and no other led on: ${reason}`, failure.error);
  if (!ways) throw unreachable("it takes no steps, so no other way can be declared for it");
  const { operation, ways: used, continuedWith } = await continueMovement(session, open, provider, modalities, ways, first, failure.error, (derived) => complete({ ways: derived }), unreachable);
  return { ...open, ...position, operation, ways: used, result: { kind: "failed", message, continuedWith } };
}

async function continueMovement(
  session: JourneySession, open: OpenMovement, provider: MaterialisationProvider, modalities: MovementModalities, ways: DerivedWays,
  first: DecidedOperation, failure: unknown, completed: (derived: DerivedWays) => Promise<DecidedOperation>, unreachable: (reason: string) => MaterialisationError
): Promise<Readonly<{ operation: TransitionPlanOperation; ways: DerivedWays; continuedWith: string }>> {
  const prepared = await session.continueWith(first.operation, first.decision, failure);
  if (prepared.kind === "continued") return { operation: first.operation, ways, continuedWith: prepared.materializationId };
  const { canonical } = modalities;
  if (prepared.kind === "refused" || !modalities.fallbacks.includes(canonical)) throw unreachable(prepared.reason);
  const authorized = await session.authorizeContinuation(prepared.failure);
  if (authorized.kind === "refused") throw unreachable(`${prepared.reason}; ${authorized.reason}`);
  const searched = await provider.search(open.movement, canonical);
  if ("none" in searched) throw unreachable(`${prepared.reason}; ${searched.none}`);
  const withFound = { ...ways, fallbacks: [...ways.fallbacks, searched.found] };
  const second = await completed(withFound);
  const tried = new Set(first.decision.fallbacks?.map(({ id }) => id));
  const untried = second.decision.fallbacks?.filter(({ id }) => !tried.has(id)) ?? [];
  const continued = await session.continueWith(second.operation, { ...second.decision, fallbacks: untried }, prepared.failure);
  if (continued.kind !== "continued") throw unreachable(`${prepared.reason}; ${continued.reason}`);
  return { operation: second.operation, ways: withFound, continuedWith: continued.materializationId };
}

/**
 * What every input mode was shown for each journey item, which has to be the same: the path and the document are one
 * for all of them, and nothing is merged to make them so.
 */
function agreedAcquisitions(prepared: readonly PreparedInputMode[]): ReadonlyMap<string, unknown> {
  const [first, ...others] = prepared;
  for (const other of others) {
    for (const item of new Set([...first!.acquisitions.keys(), ...other.acquisitions.keys()])) {
      if (isDeepStrictEqual(first!.acquisitions.get(item), other.acquisitions.get(item))) continue;
      throw new MaterialisationError({ kind: "recognition", message: `Journey ${item}: input modes ${first!.id} and ${other.id} recognized its members differently, so one path cannot be prepared for both` });
    }
  }
  return first!.acquisitions;
}

/** The document and its record. The plan compiled from the document must hold exactly what was performed. */
async function generate({ open, fingerprints }: Candidate, prepared: readonly PreparedInputMode[], compiler: ComponentOf<"model">): Promise<Readonly<{ document: string; record: MaterialisationRecord }>> {
  const { test, loaded, model, executors } = open;
  const acquisitions = agreedAcquisitions(prepared);
  const resolved = await resolveTest(test, compiler, loaded.path, loaded.env, acquisitions);
  if (resolved.incomplete.length) throw new Error(`Journey ${resolved.incomplete[0]} still lacks concrete information once everything the page showed was given to the model`);
  const document = await model.write(test.id, prepared.flatMap(({ movements }) => movements.flatMap(({ source, movement, ways }) => ways ? [{ source, movement, ways }] : [])));
  const inputModes = prepared.map(({ id, movements }) => ({
    id, fingerprints: inputModeFingerprints(loaded, open.fixtures.selectorRecipes, test.inputModes.find((mode) => mode.id === id)!), operations: movements.map(recorded)
  }));
  const path = pathOf(resolved.steps);
  const { plan, segments } = await compileTest(test, compiler, loaded.path, loaded.env, {
    document, waysOf: (journeyItem) => waysOf(journeyItem, { path, inputModes }), acquiredOf: (journeyItem) => acquisitions.get(journeyItem)
  });
  const planned = new Map(plan.operations.map((operation) => [operation.id, operation]));
  for (const [index, { id, movements }] of prepared.entries()) for (const { operation } of movements) {
    if (isDeepStrictEqual(offeredIn(inputModes[index], id, planned.get(operation.id) as TransitionPlanOperation), operation)) continue;
    throw new Error(`The generated document does not perform ${operation.transition.id} as it was prepared in input mode ${id}`);
  }
  const policies = executors.map(({ name, component }) => ({ executor: name, ...component.materialisation!.inputs.policy }));
  const recordedPath = path.map((entry): RecordedPath => {
    const acquired = acquisitions.get(entry.journey);
    return acquired === undefined ? entry : { ...entry, acquired, resolution: segments.get(entry.journey)!.references!.resolution as string };
  });
  return { document, record: newRecord({ test: test.id, fingerprints, policies, path: recordedPath, inputModes }) };
}

function recorded({ operation: { id, interaction }, expectedStart, actualPosition, result }: PreparedMovement): MaterialisedOperation {
  const { materializations = [], fallbacks = [] } = interaction.kind === "input" ? interaction : {};
  return { operation: id, ...(materializations[0] ? { canonical: materializations[0].id } : {}), fallbacks: fallbacks.map((fallback) => fallback.id), expectedStart, actualPosition, result };
}

const canonicalFailures = ({ id, movements }: PreparedInputMode): readonly CanonicalFailure[] => movements.flatMap(({ operation: { transition }, result }) =>
  result.kind === "failed" ? [{ inputMode: id, transition: transition.label ?? transition.id, message: result.message, continuedWith: result.continuedWith }] : []);

const afterMovement = (last: PreparedMovement | undefined, error: unknown): unknown => last
  ? failed(last.operation, "unreachable-destination", `it was performed, but what follows was not observed: ${errorToJourneyRunError(error).message}`, error)
  : error;

const failed = ({ transition }: Pick<RequiredMovement | TransitionPlanOperation, "transition">, kind: MaterialisationFailure["kind"], message: string, cause: unknown): MaterialisationError =>
  new MaterialisationError({ kind, message: `${transition.label ? `${transition.label} (${transition.id})` : transition.id}: ${message}` }, { cause });
