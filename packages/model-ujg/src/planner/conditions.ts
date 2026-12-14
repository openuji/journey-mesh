// Scenario-scoped Condition premises, and the Condition circumstances of each expanded Step they supplement.
// Internal to journey-model-ujg: shared only between the built-in Scenario resolver and Scenario replay, never exposed
// through extension or KernelView contracts.
import { snapshot, unsupported } from "../errors.js";
import type { UjgModel } from "../model/model.js";
import type { ConditionContext } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { ExperienceStep } from "../modules/scenario.js";

/** Explicit boolean premises scoped to one exact expanded leaf Step path. */
export type StepConditionAssumption = Readonly<{
  stepPath: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

/** Explicit boolean premises supplementing a Scenario's intended Conditions at compile time. */
export type ConditionAssumptions = Readonly<{
  conditions?: Readonly<Record<Id, boolean>>;
  steps?: readonly StepConditionAssumption[];
}>;

/** Normalized, deeply immutable premises indexed by canonical expanded Step path key. */
export type NormalizedConditionAssumptions = Readonly<{
  conditions: Readonly<Record<Id, boolean>>;
  steps: Readonly<Record<string, Readonly<Record<Id, boolean>>>>;
}>;

export type MatchedAssumptionEntry = Readonly<{
  stepPath?: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

const assumptionKeys = { conditions: true, steps: true } satisfies Record<keyof ConditionAssumptions, true>;
const stepAssumptionKeys = { stepPath: true, conditions: true } satisfies Record<keyof StepConditionAssumption, true>;

const compareCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** Strict absolute IRI check: rejects relative references, whitespace and prototype keys. */
export function isAbsoluteIri(value: unknown): value is Id {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value) && URL.canParse(value);
}

/** Unambiguous canonical key for an expanded Step path. */
export const scenarioPathKey = (path: readonly Id[]): string => JSON.stringify(path);

/** Sorted `<condition>=<true|false>` provenance strings for explicit premises. */
export function formatPremises(assumptions: Readonly<Record<Id, boolean>>): readonly string[] {
  return Object.freeze(Object.keys(assumptions).sort().map((id) => `${id}=${String(assumptions[id])}`));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: object, label: string): void {
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) unsupported(`${label} has unknown property ${key}`);
  }
}

function sortRecord<T>(entries: Iterable<readonly [string, T]>): Readonly<Record<string, T>> {
  return Object.fromEntries([...entries].sort(([left], [right]) => compareCodeUnit(left, right)));
}

/** Reports an invalid premise; the plugin's configuration edge passes one that throws a plain `Error`. */
export type ParseFailure = (message: string) => never;

/** A nonempty map of absolute Condition IRIs to strict booleans, sorted by IRI. Says nothing about the model. */
export function parseConditionMap(raw: unknown, label: string, fail: ParseFailure = unsupported): Readonly<Record<Id, boolean>> {
  if (!isPlainObject(raw)) fail(`${label} must be an object`);
  const keys = Object.keys(raw);
  if (!keys.length) fail(`${label} must not be empty`);
  for (const key of keys) {
    if (!isAbsoluteIri(key)) fail(`${label}: Condition ${JSON.stringify(key)} must be an absolute IRI`);
    if (typeof raw[key] !== "boolean") fail(`${label}.${key} must be a strict boolean`);
  }
  return sortRecord(Object.entries(raw as Record<Id, boolean>));
}

/** A nonempty expanded Step path of absolute Step IRIs. Says nothing about the selected Scenario. */
export function parseStepPath(raw: unknown, label: string, fail: ParseFailure = unsupported): readonly Id[] {
  if (!Array.isArray(raw) || !raw.length) fail(`${label} must be a nonempty array of absolute Step IRIs`);
  for (const item of raw as unknown[]) {
    if (!isAbsoluteIri(item)) fail(`${label}: Step ${JSON.stringify(item)} must be an absolute IRI`);
  }
  return raw as readonly Id[];
}

/** Parsed premises whose every Condition the model declares. */
function knownConditions(model: UjgModel, raw: unknown, label: string): Map<Id, boolean> {
  const parsed = parseConditionMap(raw, label);
  for (const id of Object.keys(parsed)) {
    if (!model.condition.conditions.has(id)) unsupported(`${label}: unknown Condition ${id}`);
  }
  return new Map(Object.entries(parsed));
}

function mergeConditionMap(target: Map<Id, boolean>, additions: ReadonlyMap<Id, boolean>, label: string): void {
  for (const [id, value] of additions) {
    if (target.has(id) && target.get(id) !== value) {
      unsupported(`${label}: conflicting boolean assumptions for Condition ${id} (${String(target.get(id))} vs ${String(value)})`);
    }
    target.set(id, value);
  }
}

/** Merge matched plugin assumption entries, already parsed by the plugin, without override; case-wide contradictions fail immediately. */
export function mergeConditionAssumptions(entries: readonly MatchedAssumptionEntry[]): ConditionAssumptions {
  const caseWide = new Map<Id, boolean>();
  const steps: StepConditionAssumption[] = [];
  for (const entry of entries) {
    const map = new Map(Object.entries(entry.conditions));
    if (entry.stepPath === undefined) mergeConditionMap(caseWide, map, "conditionAssumptions");
    else steps.push({ stepPath: entry.stepPath, conditions: sortRecord(map) });
  }
  return {
    ...(caseWide.size ? { conditions: sortRecord(caseWide) } : {}),
    ...(steps.length ? { steps } : {})
  };
}

function normalizeStepAssumption(
  raw: unknown,
  index: number,
  model: UjgModel,
  expandedPaths: ReadonlySet<string>,
  caseWide: ReadonlyMap<Id, boolean>,
  stepMaps: Map<string, Map<Id, boolean>>
): void {
  const label = `conditionAssumptions.steps[${index}]`;
  if (!isPlainObject(raw)) unsupported(`${label} must be an object`);
  assertAllowedKeys(raw, stepAssumptionKeys, label);
  const stepPath = parseStepPath(raw.stepPath, `${label}.stepPath`);
  const pathKey = scenarioPathKey(stepPath);
  if (!expandedPaths.has(pathKey)) {
    unsupported(`${label}.stepPath (${stepPath.join(" > ")}) is not an expanded Step of the selected Scenario`);
  }
  const parsed = knownConditions(model, raw.conditions, `${label}.conditions`);
  for (const [id, value] of parsed) {
    if (caseWide.has(id) && caseWide.get(id) !== value) {
      unsupported(`Conflicting assumptions for Condition ${id} on ${stepPath.join(" > ")}: case-wide ${String(caseWide.get(id))} vs Step ${String(value)}`);
    }
  }
  const existing = stepMaps.get(pathKey) ?? new Map<Id, boolean>();
  mergeConditionMap(existing, parsed, `${label} (${stepPath.join(" > ")})`);
  stepMaps.set(pathKey, existing);
}

/** Validate and normalize Scenario Condition assumptions against the model and selected Scenario expansion. */
export function normalizeConditionAssumptions(
  model: UjgModel,
  steps: readonly ExperienceStep[],
  raw: unknown
): NormalizedConditionAssumptions {
  if (!isPlainObject(raw)) unsupported("conditionAssumptions must be an object");
  assertAllowedKeys(raw, assumptionKeys, "conditionAssumptions");
  if (raw.conditions === undefined && raw.steps === undefined) {
    unsupported("conditionAssumptions must declare conditions or steps");
  }
  const caseWide = raw.conditions === undefined
    ? new Map<Id, boolean>()
    : knownConditions(model, raw.conditions, "conditionAssumptions.conditions");
  const expandedPaths = new Set(steps.map((step) => scenarioPathKey(step.scenarioPath)));
  const stepMaps = new Map<string, Map<Id, boolean>>();
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || !raw.steps.length) unsupported("conditionAssumptions.steps must be a nonempty array");
    for (let index = 0; index < raw.steps.length; index++) {
      normalizeStepAssumption(raw.steps[index], index, model, expandedPaths, caseWide, stepMaps);
    }
  }
  return snapshot({
    conditions: sortRecord(caseWide),
    steps: sortRecord([...stepMaps].map(([key, map]) => [key, sortRecord(map)] as const))
  });
}

/** Derive the immutable ConditionContext for one expanded Step and validate intended-vs-false conflicts. */
export function conditionContextFor(step: ExperienceStep, assumptions?: NormalizedConditionAssumptions): ConditionContext {
  const merged = new Map<Id, boolean>();
  if (assumptions) {
    for (const [id, value] of Object.entries(assumptions.conditions)) merged.set(id, value);
    const pathKey = scenarioPathKey(step.scenarioPath);
    if (Object.hasOwn(assumptions.steps, pathKey)) {
      const stepMap = new Map(Object.entries(assumptions.steps[pathKey]!));
      mergeConditionMap(merged, stepMap, step.scenarioPath.join(" > "));
    }
  }
  for (const id of step.effectiveConditions) {
    if (merged.get(id) === false) {
      unsupported(`${step.scenarioPath.join(" > ")}: Condition ${id} is both intended by the Step and explicitly assumed false`);
    }
  }
  return snapshot({
    intended: [...step.effectiveConditions].sort(),
    assumptions: sortRecord(merged)
  });
}
