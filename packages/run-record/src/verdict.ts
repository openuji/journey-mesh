import { checkResultKey, checkResultProblem, type JourneyCheckResult } from "@journey-mesh/core";
import { entryOpeningProblem, planCheckProblem, type JourneyPlan, type PlanCheck } from "@journey-mesh/execution-model";
import { planTransitionProblem, runResultPassed, type JourneyRunError } from "@journey-mesh/runner";
import type { RunRecord, TestRecord } from "./types.js";

type Verdict = Pick<TestRecord, "plan" | "result" | "observers" | "observerErrors" | "checkObservers">;
type IndexedCheckResults = Map<string, JourneyCheckResult | "duplicate">;

const planCheckError = (message: string): JourneyRunError => Object.freeze({ name: "PlanCheckError", message });
const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const validCheckResult = (raw: unknown): raw is JourneyCheckResult => checkResultProblem(raw) === undefined;

function planProblem(plan: unknown): string | undefined {
  if (!isPlainObject(plan) || !Array.isArray(plan.operations)) return "invalid plan";
  return planCheckProblem(plan as Pick<JourneyPlan, "operations" | "checks">);
}

function planEntryProblem(plan: Pick<JourneyPlan, "operations">): string | undefined {
  for (const operation of plan.operations) {
    if (!isPlainObject(operation)) return "invalid operation";
    const problem = entryOpeningProblem(operation);
    if (problem) return problem;
  }
  return undefined;
}

/** Validates `checkObservers` once for both structural record checks and verdict evaluation. */
function inspectCheckObservers(
  raw: unknown,
  knownChecks: ReadonlySet<string>
): Readonly<{ problems: readonly string[]; byCheck: ReadonlyMap<string, string> }> {
  if (raw === undefined) return { problems: [], byCheck: new Map() };
  if (!isPlainObject(raw)) return { problems: ["checkObservers must be a plain object"], byCheck: new Map() };
  const problems: string[] = [];
  const byCheck = new Map<string, string>();
  for (const [checkId, observerId] of Object.entries(raw)) {
    if (!knownChecks.has(checkId)) problems.push(`assigns observer for unknown plan check ${checkId}`);
    else if (!isNonEmptyString(observerId)) problems.push(`has invalid responsible observer for plan check ${checkId}`);
    else byCheck.set(checkId, observerId);
  }
  return { problems, byCheck };
}

function observerStructureProblem(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return "observers must be an array";
  for (const entry of raw) {
    if (!isPlainObject(entry) || !isNonEmptyString(entry.id) || !Array.isArray(entry.errors)) {
      return "observers must contain valid observer outputs";
    }
    if (entry.checks === undefined) continue;
    if (!Array.isArray(entry.checks)) return `observer ${entry.id} checks must be an array`;
    if (!entry.checks.every(validCheckResult)) return `observer ${entry.id} contains an invalid check result`;
  }
  return undefined;
}

function collectOneObserverChecks(
  observer: Verdict["observers"][number],
  knownChecks: ReadonlySet<string>,
  knownExecutions: ReadonlySet<string>,
  responsibleByCheck: ReadonlyMap<string, string>,
  results: IndexedCheckResults,
  errors: JourneyRunError[]
): void {
  const rawChecks: unknown = observer.checks;
  if (rawChecks === undefined) return;
  if (!Array.isArray(rawChecks)) {
    errors.push(planCheckError(`Observer ${observer.id} checks must be an array`));
    return;
  }
  for (const item of rawChecks) {
    if (!validCheckResult(item)) {
      errors.push(planCheckError(`Observer ${observer.id} reported an invalid check result`));
      continue;
    }
    const key = checkResultKey(item.checkId, item.executionId);
    if (results.has(key)) {
      results.set(key, "duplicate");
      errors.push(planCheckError(`Observer ${observer.id} reported duplicate result for plan check ${item.checkId} in execution ${item.executionId}`));
      continue;
    }
    results.set(key, item);
    const owner = responsibleByCheck.get(item.checkId);
    if (!knownChecks.has(item.checkId)) errors.push(planCheckError(`Observer ${observer.id} reported unknown plan check ${item.checkId}`));
    else if (!knownExecutions.has(item.executionId)) errors.push(planCheckError(`Observer ${observer.id} reported plan check ${item.checkId} for unknown execution ${item.executionId}`));
    else if (owner !== observer.id) errors.push(planCheckError(`Observer ${observer.id} reported plan check ${item.checkId}, which belongs to ${owner ?? "no responsible observer"}`));
  }
}

function collectObserverChecks(
  observers: Verdict["observers"],
  knownChecks: ReadonlySet<string>,
  knownExecutions: ReadonlySet<string>,
  responsibleByCheck: ReadonlyMap<string, string>
): Readonly<{ errors: JourneyRunError[]; byObserver: ReadonlyMap<string, IndexedCheckResults> }> {
  const errors: JourneyRunError[] = [];
  const byObserver = new Map<string, IndexedCheckResults>();
  for (const observer of observers) {
    const existing = byObserver.get(observer.id);
    if (existing) errors.push(planCheckError(`Duplicate observer output ${observer.id}`));
    const results = existing ?? new Map<string, JourneyCheckResult | "duplicate">();
    if (!existing) byObserver.set(observer.id, results);
    collectOneObserverChecks(observer, knownChecks, knownExecutions, responsibleByCheck, results, errors);
  }
  return { errors, byObserver };
}

function requiredCheckFailures(
  planChecks: readonly PlanCheck[],
  responsibleByCheck: ReadonlyMap<string, string>,
  byObserver: ReadonlyMap<string, IndexedCheckResults>,
  passedExecutions: readonly string[]
): JourneyRunError[] {
  const errors: JourneyRunError[] = [];
  for (const check of planChecks) {
    const responsibleId = responsibleByCheck.get(check.id);
    if (!responsibleId) {
      errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) has no responsible observer recorded`));
      continue;
    }
    const results = byObserver.get(responsibleId);
    if (!results) {
      errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) responsible observer ${responsibleId} produced no output`));
      continue;
    }
    for (const executionId of passedExecutions) {
      const match = results.get(checkResultKey(check.id, executionId));
      if (!match) {
        errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) produced no result from observer ${responsibleId} for execution ${executionId}`));
      } else if (match !== "duplicate" && match.status !== "passed") {
        const detail = match.message ? `: ${match.message}` : "";
        errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) failed in execution ${executionId}${detail}`));
      }
    }
  }
  return errors;
}

/**
 * Every plan-check failure: unauthorized, unknown, malformed, or duplicate check results from any observer,
 * invalid responsible-observer assignments, and any declared check lacking exactly one passed result
 * from its responsible observer on each passed execution.
 */
export function planCheckFailures(test: Verdict): readonly JourneyRunError[] {
  const invalidPlan = planProblem(test.plan);
  if (invalidPlan) return [planCheckError(invalidPlan)];
  const planChecks = test.plan.checks ?? [];
  const knownChecks = new Set(planChecks.map((check) => check.id));
  const knownExecutions = new Set(test.result.executions.map((execution) => execution.executionId));
  const { problems: assignmentProblems, byCheck: responsibleByCheck } = inspectCheckObservers(test.checkObservers, knownChecks);
  const { errors: observerErrors, byObserver } = collectObserverChecks(test.observers, knownChecks, knownExecutions, responsibleByCheck);
  const violations = [...assignmentProblems.map(planCheckError), ...observerErrors];
  if (!planChecks.length) return violations;
  const passedExecutions = test.result.executions.filter((execution) => execution.outcome.kind === "passed").map((execution) => execution.executionId);
  return [...violations, ...requiredCheckFailures(planChecks, responsibleByCheck, byObserver, passedExecutions)];
}

/** Every failure that makes a test fail: execution errors, unconfirmed disposal, invalid observer outputs, observer findings, and plan check failures. */
export function testFailures(test: Verdict): readonly JourneyRunError[] {
  const unconfirmed = test.result.resourceDisposition.kind === "unknown" && !test.result.errors.length
    ? test.result.resourceDisposition.errors
    : [];
  return [...test.result.errors, ...unconfirmed, ...test.observerErrors, ...test.observers.flatMap((output) => output.errors), ...planCheckFailures(test)];
}

/**
 * The single pass rule. It depends on execution, confirmed resource disposal, and evidence only, never on reporting.
 * The execution verdict is derived from what was executed (`runResultPassed`), never taken from a stored `ok`.
 */
export function testPassed(test: Verdict): boolean {
  return runResultPassed(test.result)
    && !test.observerErrors.length
    && test.observers.every((output) => !output.errors.length)
    && !planCheckFailures(test).length;
}

type SuiteVerdict = Pick<RunRecord, "errors" | "selectedTests"> & Readonly<{ tests: readonly Readonly<{ id: string; ok: boolean }>[] }>;

/**
 * The suite verdict: no suite error, the same test IDs selected and recorded (each once), and every recorded test passed.
 * Cancellation is a suite error, so a cancelled suite never passes.
 */
export function suitePassed(run: SuiteVerdict): boolean {
  return !run.errors.length
    && sameUniqueIds(run.selectedTests, run.tests.map((test) => test.id))
    && run.tests.every((test) => test.ok);
}

function sameUniqueIds(left: readonly string[], right: readonly string[]): boolean {
  const ids = new Set(left);
  return ids.size === left.length && new Set(right).size === right.length && right.length === left.length && right.every((id) => ids.has(id));
}

type TestVerdict = Verdict & Pick<TestRecord, "id" | "ok">;

/** A continuation is recorded only for a failed transition, with a fallback that the plan declares for it. */
function continuationProblem({ plan, result }: Pick<Verdict, "plan" | "result">): string | undefined {
  for (const { operationId, outcome, continuedWith } of result.evidence.executions.flatMap(({ operations }) => operations)) {
    if (continuedWith === undefined) continue;
    const operation = plan.operations.find(({ id }) => id === operationId);
    const fallbacks = operation?.kind === "transition" && operation.interaction.kind === "input" ? operation.interaction.fallbacks ?? [] : [];
    if (outcome.kind !== "failed") return `operation ${operationId} continued with ${continuedWith} but did not fail`;
    if (!fallbacks.some(({ id }) => id === continuedWith)) return `operation ${operationId} continued with ${continuedWith}, which the plan does not declare as a fallback`;
  }
  return undefined;
}

/** Throws unless a test record's structure and stored verdicts are valid and consistent. Both writer and reader call it. */
export function checkTestVerdict(test: TestVerdict): void {
  const invalidPlan = planProblem(test.plan);
  const structureProblem = invalidPlan
    ?? planEntryProblem(test.plan)
    ?? planTransitionProblem(test.plan)
    ?? inspectCheckObservers(test.checkObservers, new Set((test.plan.checks ?? []).map((check) => check.id))).problems[0]
    ?? continuationProblem(test)
    ?? observerStructureProblem(test.observers);
  if (structureProblem) throw new Error(`Test record ${test.id}: ${structureProblem}`);
  rejectRepeated(test.observers.map((output) => output.id), `Test record ${test.id} records observer`);
  if (test.result.ok !== runResultPassed(test.result)) {
    throw new Error(`Test record ${test.id} stored result.ok (${String(test.result.ok)}) contradicts runResultPassed()`);
  }
  if (test.ok !== testPassed(test)) throw new Error(`Test record ${test.id} stored ok (${String(test.ok)}) contradicts testPassed()`);
}

/**
 * Throws when a run selects or records a test ID twice, or its stored verdict is not `suitePassed`. Works on `run.json`
 * entries and on a full `SuiteRun`; the writer and the reader both call it. `label` names the record in the error.
 */
export function checkRunVerdict(run: SuiteVerdict & Readonly<{ ok: boolean }>, label: string): void {
  rejectRepeated(run.selectedTests, `${label} selects test`);
  rejectRepeated(run.tests.map((test) => test.id), `${label} records test`);
  if (run.ok !== suitePassed(run)) throw new Error(`${label} stored ok (${String(run.ok)}) contradicts suitePassed()`);
}

function rejectRepeated(ids: readonly string[], what: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`${what} ${id} more than once`);
    seen.add(id);
  }
}
