import { immutableSnapshot } from "@journey-mesh/core";
import { dirname, relative, resolve, sep } from "node:path";
import { entryOpeningProblem, immutableJourneyPlan, stepCheckProblem, type EntryTarget, type JourneyPlanSource, type JourneySourceReferences, type PlanCheck } from "@journey-mesh/execution-model";
import type { JourneyModelCompiler, JourneyModelView, ModelCompileRequest, PathFrontier, RequiredMovement, ResolvedPathStep } from "@journey-mesh/plugin";
import { planTransitionProblem, type JourneyPlan, type JourneyPlanOperation, type JourneyStep } from "@journey-mesh/runner";
import { interpolate, type Environment } from "./config/load.js";
import type { JourneyItemConfig, TestConfig } from "./config/schema.js";

/** One configured journey item inside a test path, and the executor that executes it. */
export type Segment = Readonly<{
  id: string; executor: string; journeyId: string; source: string;
  /** The item's configured operation names, mapped to prefixed step IDs. */
  aliases: Readonly<Record<string, string>>;
  /** The model's plan-level provenance for this item, such as a resolver's evidence. */
  references?: JourneySourceReferences;
}>;
/** One authoritative ordered path of a test (either compiled operations or resolved steps before materialisation). */
export type TestPath<S extends JourneyStep = JourneyStep> = Readonly<{
  id: string;
  steps: readonly S[];
  segments: ReadonlyMap<string, Segment>;
  checks?: readonly PlanCheck[];
}>;
export type CompiledTest = Readonly<{
  plan: JourneyPlan;
  segments: ReadonlyMap<string, Segment>;
  /** Model document snapshots by segment source, recorded with the run. */
  views: ReadonlyMap<string, JourneyModelView>;
}>;
/** A movement of a test whose way is still open, and the document of its journey item. */
export type OpenMovement = Readonly<{ source: string; movement: RequiredMovement }>;
/**
 * A test's resolved semantic path before materialisations are bound. Never carries a `JourneyPlan`. A journey item that
 * stops where concrete information is missing is a prefix of its path, and is named by `incomplete`.
 */
export type ResolvedTest = TestPath<ResolvedPathStep> & Readonly<{ movements: ReadonlyMap<string, OpenMovement>; incomplete: readonly string[] }>;

/** Project a compiled test as a `TestPath` without copying its plan. */
export const testPathOf = ({ plan, segments }: CompiledTest): TestPath<JourneyPlanOperation> =>
  Object.freeze({ id: plan.id, steps: plan.operations, segments, ...(plan.checks ? { checks: plan.checks } : {}) });

/** The segment of a step. Every step of a composed test has one. */
export function segmentOf(path: Pick<TestPath, "segments">, step: Pick<JourneyStep, "id" | "segment">): Segment {
  const segment = step.segment === undefined ? undefined : path.segments.get(step.segment);
  if (!segment) throw new Error(`Operation ${step.id} belongs to no configured journey`);
  return segment;
}

/**
 * The step ID that an operation reference `<journey item>.<alias>` names, if it names one. Journey item IDs
 * contain no `.`, so the first one separates the item from its alias.
 */
export function aliasedOperation(segments: ReadonlyMap<string, Segment>, reference: string): string | undefined {
  const dot = reference.indexOf(".");
  const aliases = dot < 0 ? undefined : segments.get(reference.slice(0, dot))?.aliases;
  const alias = reference.slice(dot + 1);
  return aliases && Object.hasOwn(aliases, alias) ? aliases[alias] : undefined;
}

/** What a journey item asks of its model, with what the model was given of the application's concrete members, if it was. */
export function compileRequest(testId: string, item: JourneyItemConfig, representation?: unknown): ModelCompileRequest {
  const hasChecks = (item.checks?.length ?? 0) > 0;
  return {
    testId, segment: item.id, ...(item.resolver ? { resolver: item.resolver } : {}), ...(hasChecks ? { checks: item.checks } : {}),
    ...(representation === undefined ? {} : { representation })
  };
}

/** `incomplete`: the path stops at a frontier, so that it is only a prefix of what the item performs. */
type ChildPath<S extends JourneyStep> = Readonly<{ id: string; source?: JourneyPlanSource; steps: readonly S[]; checks?: readonly PlanCheck[]; incomplete?: boolean }>;

function appendPrefixedChecks<S extends JourneyStep>(checks: PlanCheck[], child: ChildPath<S>, itemId: string, prefix: string): void {
  const problem = child.steps.map(entryOpeningProblem).find(Boolean) ?? stepCheckProblem(child.steps, child.checks);
  if (problem) throw new Error(`Journey ${itemId}: ${problem}`);
  for (const check of child.checks ?? []) {
    checks.push({ ...check, id: prefix + check.id, at: prefix + check.at, ...(check.target === undefined ? {} : { target: prefix + check.target }) });
  }
}

/** The document of a journey item. */
export const sourceOf = (item: JourneyItemConfig, configPath: string, env: Environment): string =>
  resolve(dirname(configPath), interpolate(item.source, env, `journey ${item.id}.source`));

const sourceRefOf = (source: string, configPath: string): string => relative(dirname(configPath), source).split(sep).join("/");
const prefixOf = (item: JourneyItemConfig): string => `${encodeURIComponent(item.id)}/`;

/**
 * A generated document, the IDs of the materializations that each of a test's journey items performs, and what the model
 * was given of the application's concrete members for each of them, if anything.
 */
export type PerformedMaterialisation = Readonly<{ document: string; waysOf(journeyItem: string): readonly string[]; representationOf?(journeyItem: string): unknown }>;

/** Plans with the model's own materializations, or with those of a generated document only. */
export async function compileTest(test: TestConfig, compiler: JourneyModelCompiler, configPath: string, env: Environment, materialisation?: PerformedMaterialisation): Promise<CompiledTest> {
  const views = new Map<string, JourneyModelView>();
  const composed = await composeJourneys(test, compiler, configPath, env, async (source, item) => {
    const child = await compiler.compile(source, item.select, {
      ...compileRequest(test.id, item, materialisation?.representationOf?.(item.id)),
      ...(materialisation === undefined ? {} : { materialisation: materialisation.document, ways: materialisation.waysOf(item.id) })
    });
    const problem = child.operations.length ? planTransitionProblem(child) : undefined;
    if (problem) throw new Error(`Journey ${item.id}: ${problem}`);
    const sourceRef = sourceRefOf(source, configPath);
    if (!views.has(sourceRef)) { const view = await compiler.view?.(source); if (view) views.set(sourceRef, view); }
    return { id: child.id, source: child.source, steps: child.operations, checks: child.checks };
  });
  const plan = immutableJourneyPlan<JourneyPlan>({ id: test.id, operations: composed.steps, ...(composed.checks ? { checks: composed.checks } : {}) });
  return Object.freeze({ plan, segments: composed.segments, views: immutableMap(views) });
}

/**
 * Resolve a test's ordered semantic path, preserving sequence, segment, provenance, aliases and checks. Each item is
 * resolved with what the model was given of its application's members in `representations`, if anything.
 */
export async function resolveTest(
  test: TestConfig, compiler: JourneyModelCompiler, configPath: string, env: Environment, representations: ReadonlyMap<string, unknown> = new Map()
): Promise<ResolvedTest> {
  const { materialisation } = compiler;
  if (!materialisation) throw new Error("The model plugin cannot plan with a materialisation");
  const sources = new Map<string, string>();
  const incomplete: string[] = [];
  const composed = await composeJourneys(test, compiler, configPath, env, async (source, item) => {
    sources.set(item.id, source);
    const { frontier, history: _history, ...path } = await materialisation.resolvePath(source, item.select, compileRequest(test.id, item, representations.get(item.id)));
    if (frontier) incomplete.push(item.id);
    return { ...path, ...(frontier ? { incomplete: true } : {}) };
  });
  const steps = immutableSnapshot(composed.steps);
  const checks = composed.checks ? immutableSnapshot(composed.checks) : undefined;
  const movements = new Map<string, OpenMovement>();
  for (const step of steps) if (step.kind === "required-movement") movements.set(step.id, Object.freeze({ source: sources.get(step.segment!)!, movement: step }));
  return Object.freeze({ id: composed.id, steps, segments: composed.segments, ...(checks ? { checks } : {}), movements, incomplete });
}

/**
 * Compose each journey item sequentially, prefixing step IDs and checks with the item ID so repeated model steps
 * stay distinct. Preserves sequence, segment identity, provenance, aliases and check associations for both compiled
 * plans and unresolved paths.
 */
async function composeJourneys<S extends JourneyStep>(
  test: TestConfig, compiler: JourneyModelCompiler, configPath: string, env: Environment,
  stepsOf: (source: string, item: JourneyItemConfig) => Promise<ChildPath<S>>
): Promise<TestPath<S>> {
  const steps: S[] = [];
  const checks: PlanCheck[] = [];
  const segments = new Map<string, Segment>();
  for (const item of test.journeys) {
    const source = sourceOf(item, configPath, env);
    // Provenance stays relative to the configuration, so run records carry no local paths.
    const sourceRef = sourceRefOf(source, configPath);
    const child = await stepsOf(source, item);
    if (!child.steps.length && !child.incomplete) throw new Error(`Journey ${item.id} has no executable operations`);
    const prefix = prefixOf(item);
    appendPrefixedChecks(checks, child, item.id, prefix);
    // An operation that a path only reaches past its frontier is named when it is known.
    const aliases = child.incomplete ? {} : Object.fromEntries(Object.entries(item.operations).map(([name, selector]) => {
      const matched = compiler.resolveOperation({ id: child.id, operations: child.steps }, selector);
      if (!child.steps.includes(matched)) throw new Error("Model selector returned an operation outside its plan");
      return [name, prefix + matched.id];
    }));
    const references = child.source?.references;
    segments.set(item.id, Object.freeze({ id: item.id, executor: item.executor, journeyId: item.select, source: sourceRef, aliases, ...(references ? { references } : {}) }));
    steps.push(...composedSteps(item, source, configPath, child, steps.length));
  }
  return { id: test.id, steps, segments: immutableMap(segments), ...(checks.length ? { checks } : {}) };
}

/**
 * What a journey item's resolved path is as part of the test: its operations prefixed by the item, in the test's sequence
 * from `offset`, with the provenance of the item's document. The same for a path that stops at a frontier.
 */
export function composedSteps<S extends EntryTarget>(item: JourneyItemConfig, source: string, configPath: string, child: Readonly<{ source?: JourneyPlanSource; steps: readonly S[] }>, offset: number): S[] {
  return child.steps.map((step, index) => composed(item, source, configPath, child, step, offset + index));
}

function composed<S extends EntryTarget>(item: JourneyItemConfig, source: string, configPath: string, child: Readonly<{ source?: JourneyPlanSource }>, step: S, sequence: number): S {
  const sourceRef = sourceRefOf(source, configPath);
  return {
    ...step, id: prefixOf(item) + step.id, sequence, segment: item.id,
    source: { references: {
      ...step.source?.references,
      originalOperationId: step.id, documentId: !child.source?.documentId || child.source.documentId === source ? sourceRef : child.source.documentId, source: sourceRef, journeyId: item.select
    } }
  };
}

/** Where a frontier is read, as the test's own operation: the target a path stopped at, in the item and the test's sequence. */
export const composedFrontier = (item: JourneyItemConfig, source: string, configPath: string, child: Readonly<{ source?: JourneyPlanSource }>, { target, ...frontier }: PathFrontier, offset: number): PathFrontier =>
  ({ ...frontier, target: composed(item, source, configPath, child, target, offset + target.sequence) });

/** Expose a read-only facade, not a frozen Map whose .set() still mutates it. */
function immutableMap<K, V>(source: ReadonlyMap<K, V>): ReadonlyMap<K, V> {
  const data = new Map([...source].map(([key, value]) => [key, immutableSnapshot(value) as V]));
  const facade: ReadonlyMap<K, V> = Object.freeze({
    size: data.size, get: (key: K) => data.get(key), has: (key: K) => data.has(key),
    keys: () => data.keys(), values: () => data.values(), entries: () => data.entries(),
    [Symbol.iterator]: () => data[Symbol.iterator](),
    forEach: (callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) => data.forEach((value, key) => callback.call(thisArg, value, key, facade))
  });
  return facade;
}
