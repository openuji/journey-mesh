import { immutableSnapshot } from "@journey-mesh/core";
import { dirname, relative, resolve, sep } from "node:path";
import { entryOpeningProblem, immutableJourneyPlan, planCheckProblem, type JourneySourceReferences, type PlanCheck } from "@journey-mesh/execution-model";
import type { JourneyModelCompiler, JourneyModelView, ModelCompileRequest } from "@journey-mesh/plugin";
import { assertExecutablePlan, planTransitionProblem, type JourneyPlan, type JourneyPlanOperation } from "@journey-mesh/runner";
import { interpolate, type Environment } from "./config/load.js";
import type { JourneyItemConfig, TestConfig } from "./config/schema.js";

/** One configured journey item inside a test plan, and the executor that executes it. */
export type Segment = Readonly<{
  id: string; executor: string; journeyId: string; source: string;
  /** The item's configured operation names, mapped to plan operation IDs. */
  aliases: Readonly<Record<string, string>>;
  /** The model's plan-level provenance for this item, such as a resolver's evidence. */
  references?: JourneySourceReferences;
}>;
export type CompiledTest = Readonly<{
  plan: JourneyPlan;
  segments: ReadonlyMap<string, Segment>;
  /** Model document snapshots by segment source, recorded with the run. */
  views: ReadonlyMap<string, JourneyModelView>;
}>;

/** The segment of a compiled operation. Every operation of a compiled test has one. */
export function segmentOf(compiled: CompiledTest, operation: JourneyPlanOperation): Segment {
  const segment = operation.segment === undefined ? undefined : compiled.segments.get(operation.segment);
  if (!segment) throw new Error(`Operation ${operation.id} belongs to no configured journey`);
  return segment;
}

/**
 * The plan operation ID that an operation reference `<journey item>.<alias>` names, if it names one. Journey item IDs
 * contain no `.`, so the first one separates the item from its alias.
 */
export function aliasedOperation(segments: ReadonlyMap<string, Segment>, reference: string): string | undefined {
  const dot = reference.indexOf(".");
  const aliases = dot < 0 ? undefined : segments.get(reference.slice(0, dot))?.aliases;
  const alias = reference.slice(dot + 1);
  return aliases && Object.hasOwn(aliases, alias) ? aliases[alias] : undefined;
}

function compileRequest(testId: string, item: JourneyItemConfig): ModelCompileRequest {
  const hasChecks = (item.checks?.length ?? 0) > 0;
  return {
    testId,
    segment: item.id,
    ...(item.resolver ? { resolver: item.resolver } : {}),
    ...(hasChecks ? { checks: item.checks } : {})
  };
}

function appendPrefixedChecks(checks: PlanCheck[], child: JourneyPlan, itemId: string, prefix: string): void {
  const problem = child.operations.map(entryOpeningProblem).find(Boolean) ?? planTransitionProblem(child) ?? planCheckProblem(child);
  if (problem) throw new Error(`Journey ${itemId}: ${problem}`);
  for (const check of child.checks ?? []) {
    checks.push({
      ...check,
      id: prefix + check.id,
      at: prefix + check.at,
      ...(check.target === undefined ? {} : { target: prefix + check.target })
    });
  }
}

/**
 * Compile each journey item and concatenate them into one sequential plan, identified by the test. Operation IDs are
 * prefixed with the item so repeated model operations stay distinct; `segment` records the item. The plan has no
 * model source of its own: each item's aliases and model provenance stay with its segment.
 */
export async function compileTest(test: TestConfig, compiler: JourneyModelCompiler, configPath: string, env: Environment): Promise<CompiledTest> {
  const operations: JourneyPlanOperation[] = [];
  const checks: PlanCheck[] = [];
  const segments = new Map<string, Segment>();
  const views = new Map<string, JourneyModelView>();
  for (const item of test.journeys) {
    const source = resolve(dirname(configPath), interpolate(item.source, env, `journey ${item.id}.source`));
    // Provenance stays relative to the configuration, so run records carry no local paths.
    const sourceRef = relative(dirname(configPath), source).split(sep).join("/");
    const child = await compiler.compile(source, item.select, compileRequest(test.id, item));
    assertExecutablePlan(child);
    if (!child.operations.length) throw new Error(`Journey ${item.id} has no executable operations`);
    const prefix = `${encodeURIComponent(item.id)}/`;
    appendPrefixedChecks(checks, child, item.id, prefix);
    const aliases = Object.fromEntries(Object.entries(item.operations).map(([name, selector]) => {
      const operation = compiler.resolveOperation(child, selector);
      if (!child.operations.includes(operation)) throw new Error("Model selector returned an operation outside its plan");
      return [name, prefix + operation.id];
    }));
    const references = child.source?.references;
    segments.set(item.id, Object.freeze({ id: item.id, executor: item.executor, journeyId: item.select, source: sourceRef, aliases, ...(references ? { references } : {}) }));
    if (!views.has(sourceRef)) {
      const view = await compiler.view?.(source);
      if (view) views.set(sourceRef, view);
    }
    for (const operation of child.operations) {
      operations.push({
        ...operation, id: prefix + operation.id, sequence: operations.length, segment: item.id,
        source: { references: {
          ...operation.source?.references,
          originalOperationId: operation.id, documentId: !child.source?.documentId || child.source.documentId === source ? sourceRef : child.source.documentId, source: sourceRef, journeyId: item.select
        } }
      });
    }
  }
  const plan = immutableJourneyPlan<JourneyPlan>({ id: test.id, operations, ...(checks.length ? { checks } : {}) });
  return Object.freeze({ plan, segments: immutableMap(segments), views: immutableMap(views) });
}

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
