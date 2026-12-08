import { planCheckProblem, type PlanCheck } from "@openuji/journey-execution-model";
import { runResultPassed, type JourneyRunError } from "@openuji/journey-runner";
import type { RunRecord, TestRecord } from "./types.js";

type Verdict = Pick<TestRecord, "plan" | "result" | "observers" | "observerErrors" | "checkObservers">;

const planCheckError = (message: string): JourneyRunError => Object.freeze({ name: "PlanCheckError", message });

function collectObserverCheckErrors(
  observer: Verdict["observers"][number],
  knownChecks: ReadonlySet<string>,
  knownExecutions: ReadonlySet<string>,
  responsibleByCheck: ReadonlyMap<string, string>,
  errors: JourneyRunError[]
): void {
  const seen = new Set<string>();
  for (const result of observer.checks ?? []) {
    const pair = JSON.stringify([result.checkId, result.executionId]);
    if (seen.has(pair)) {
      errors.push(planCheckError(`Observer ${observer.id} reported duplicate result for plan check ${result.checkId} in execution ${result.executionId}`));
      continue;
    }
    seen.add(pair);
    if (!knownChecks.has(result.checkId)) {
      errors.push(planCheckError(`Observer ${observer.id} reported unknown plan check ${result.checkId}`));
      continue;
    }
    if (!knownExecutions.has(result.executionId)) {
      errors.push(planCheckError(`Observer ${observer.id} reported plan check ${result.checkId} for unknown execution ${result.executionId}`));
      continue;
    }
    const owner = responsibleByCheck.get(result.checkId);
    if (owner !== observer.id) {
      errors.push(planCheckError(`Observer ${observer.id} reported plan check ${result.checkId}, which belongs to ${owner ?? "no responsible observer"}`));
    }
  }
}

function observerCheckViolations(
  observers: Verdict["observers"],
  knownChecks: ReadonlySet<string>,
  knownExecutions: ReadonlySet<string>,
  responsibleByCheck: ReadonlyMap<string, string>
): JourneyRunError[] {
  const errors: JourneyRunError[] = [];
  const seenObservers = new Set<string>();
  for (const observer of observers) {
    if (seenObservers.has(observer.id)) errors.push(planCheckError(`Duplicate observer output ${observer.id}`));
    seenObservers.add(observer.id);
    collectObserverCheckErrors(observer, knownChecks, knownExecutions, responsibleByCheck, errors);
  }
  return errors;
}

function requiredCheckFailures(
  planChecks: readonly PlanCheck[],
  responsibleByCheck: ReadonlyMap<string, string>,
  observersById: ReadonlyMap<string, Verdict["observers"][number]>,
  passedExecutions: readonly string[]
): JourneyRunError[] {
  const errors: JourneyRunError[] = [];
  for (const check of planChecks) {
    const responsibleId = responsibleByCheck.get(check.id);
    if (!responsibleId) {
      errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) has no responsible observer recorded`));
      continue;
    }
    const observer = observersById.get(responsibleId);
    if (!observer) {
      errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) responsible observer ${responsibleId} produced no output`));
      continue;
    }
    for (const executionId of passedExecutions) {
      const matches = (observer.checks ?? []).filter((item) => item.checkId === check.id && item.executionId === executionId);
      if (matches.length === 0) {
        errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) produced no result from observer ${responsibleId} for execution ${executionId}`));
      } else if (matches.length === 1 && matches[0]!.status !== "passed") {
        const detail = matches[0]!.message ? `: ${matches[0]!.message}` : "";
        errors.push(planCheckError(`Plan check ${check.id} (${check.kind}) failed in execution ${executionId}${detail}`));
      }
    }
  }
  return errors;
}

function checkObserverAssignmentErrors(
  responsibleByCheck: ReadonlyMap<string, string>,
  knownChecks: ReadonlySet<string>
): JourneyRunError[] {
  const errors: JourneyRunError[] = [];
  for (const [checkId, observerId] of responsibleByCheck) {
    if (!knownChecks.has(checkId)) {
      errors.push(planCheckError(`Responsible observer ${String(observerId)} is assigned to unknown plan check ${checkId}`));
    } else if (typeof observerId !== "string" || !observerId.trim()) {
      errors.push(planCheckError(`Plan check ${checkId} has invalid responsible observer`));
    }
  }
  return errors;
}

/**
 * Every plan-check failure: unauthorized, unknown, or duplicate check results from any observer,
 * invalid responsible-observer assignments, and any declared check lacking exactly one passed result
 * from its responsible observer on each passed execution.
 */
export function planCheckFailures(test: Verdict): readonly JourneyRunError[] {
  const planChecks = test.plan.checks ?? [];
  const knownChecks = new Set(planChecks.map((check) => check.id));
  const knownExecutions = new Set(test.result.executions.map((execution) => execution.executionId));
  const responsibleByCheck = new Map(Object.entries(test.checkObservers ?? {}));
  const violations = [
    ...checkObserverAssignmentErrors(responsibleByCheck, knownChecks),
    ...observerCheckViolations(test.observers, knownChecks, knownExecutions, responsibleByCheck)
  ];
  if (!planChecks.length) return violations;
  const observersById = new Map(test.observers.map((output) => [output.id, output]));
  const passedExecutions = test.result.executions.filter((execution) => execution.outcome.kind === "passed").map((execution) => execution.executionId);
  return [...violations, ...requiredCheckFailures(planChecks, responsibleByCheck, observersById, passedExecutions)];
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

/** Throws unless a test record's stored verdicts are the ones derived from it. The writer and the reader both call it. */
export function checkTestVerdict(test: TestVerdict): void {
  const checkProblem = planCheckProblem(test.plan);
  if (checkProblem) throw new Error(`Test record ${test.id}: ${checkProblem}`);
  rejectUnknownCheckObservers(test);
  rejectRepeated(test.observers.map((output) => output.id), `Test record ${test.id} records observer`);
  if (test.result.ok !== runResultPassed(test.result)) {
    throw new Error(`Test record ${test.id} stored result.ok (${String(test.result.ok)}) contradicts runResultPassed()`);
  }
  if (test.ok !== testPassed(test)) throw new Error(`Test record ${test.id} stored ok (${String(test.ok)}) contradicts testPassed()`);
}

function rejectUnknownCheckObservers(test: TestVerdict): void {
  if (!test.checkObservers) return;
  const known = new Set((test.plan.checks ?? []).map((check) => check.id));
  for (const [checkId, observerId] of Object.entries(test.checkObservers)) {
    if (!known.has(checkId)) throw new Error(`Test record ${test.id} assigns observer for unknown plan check ${checkId}`);
    if (typeof observerId !== "string" || !observerId.trim()) throw new Error(`Test record ${test.id} has invalid responsible observer for plan check ${checkId}`);
  }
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
