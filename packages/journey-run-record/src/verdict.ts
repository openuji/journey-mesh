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
 * The suite verdict: no suite error, every selected test recorded, and every recorded test passed.
 * Cancellation is a suite error, so a cancelled suite never passes.
 */
export function suitePassed(run: SuiteVerdict): boolean {
  return !run.errors.length
    && run.tests.length === run.selectedTests.length
    && run.selectedTests.every((id) => run.tests.some((test) => test.id === id))
    && run.tests.every((test) => test.ok);
}
