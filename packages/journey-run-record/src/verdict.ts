import { runResultPassed, type JourneyRunError } from "@openuji/journey-runner";
import type { RunRecord, TestRecord } from "./types.js";

type Verdict = Pick<TestRecord, "result" | "observers" | "observerErrors">;

/** Every failure that makes a test fail: execution errors, unconfirmed disposal, invalid observer outputs, and observer policy findings. */
export function testFailures(test: Verdict): readonly JourneyRunError[] {
  const unconfirmed = test.result.resourceDisposition.kind === "unknown" && !test.result.errors.length
    ? test.result.resourceDisposition.errors
    : [];
  return [...test.result.errors, ...unconfirmed, ...test.observerErrors, ...test.observers.flatMap((output) => output.errors)];
}

/**
 * The single pass rule. It depends on execution, confirmed resource disposal, and evidence only, never on reporting.
 * The execution verdict is derived from what was executed (`runResultPassed`), never taken from a stored `ok`.
 */
export function testPassed(test: Verdict): boolean {
  return runResultPassed(test.result)
    && !test.observerErrors.length
    && test.observers.every((output) => !output.errors.length);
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
