import type { JourneyObserverOutput } from "@journey-mesh/core";
import type { JourneyPlan, JourneySourceReferences } from "@journey-mesh/execution-model";
import type { JourneyRunError, RunResult } from "@journey-mesh/runner";
import type { JourneyArtifact, SourceIdentity } from "@journey-mesh/plugin";

export const runRecordFormat = "journey-mesh/run";
export const testRecordFormat = "journey-mesh/run/test";
/**
 * The format version written and accepted today. Readers reject older, newer, or mixed-version records. Version 7:
 * a failed transition can record the fallback the journey went on with. A version 6 reader would drop it and show the
 * operations after it as ordinary passes.
 */
export const runRecordVersion = 7;

/** A file registered during a run. `href` is relative to the run directory. */
export type EvidenceFile = JourneyArtifact;
/** One configured journey of a test, the executor that ran it, and the key of its model snapshot. */
export type JourneySegment = Readonly<{
  id: string; journeyId: string; executor: string; view?: string;
  /** The model's plan-level provenance for this journey, such as a resolver's evidence. */
  references?: JourneySourceReferences;
}>;
/** A snapshot of the journey model document a test was compiled from, recorded with the run. */
export type JourneyView = Readonly<{ format: string; document: unknown }>;

/** Everything one test executed and observed. No presentation data and no report options. */
export type TestRecord = Readonly<{
  format: typeof testRecordFormat;
  version: typeof runRecordVersion;
  id: string;
  /** The verdict: see `testPassed`. */
  ok: boolean;
  segments: readonly JourneySegment[];
  views: Readonly<Record<string, JourneyView>>;
  plan: JourneyPlan;
  /** Responsible observer output ID for each check in `plan.checks`, resolved at preflight. */
  checkObservers?: Readonly<Record<string, string>>;
  result: RunResult;
  observers: readonly JourneyObserverOutput[];
  /** Observer outputs that failed or were invalid; their evidence is missing from `observers`. */
  observerErrors: readonly JourneyRunError[];
  files: readonly EvidenceFile[];
}>;

export type TestEntry = Readonly<{ id: string; ok: boolean; href: string }>;

/** The index of a run directory (`run.json`). */
export type RunRecord = Readonly<{
  format: typeof runRecordFormat;
  version: typeof runRecordVersion;
  label?: string;
  target?: SourceIdentity;
  /** The verdict: see `suitePassed`. */
  ok: boolean;
  /** The IDs of the tests the run selected, so a reader can tell a test that never ran from one that was not selected. */
  selectedTests: readonly string[];
  startedAt: string;
  finishedAt: string;
  errors: readonly JourneyRunError[];
  /** What services provided, by service key. Never credentials or runtime paths. */
  provenance: Readonly<Record<string, unknown>>;
  /** Suite and service files. */
  files: readonly EvidenceFile[];
  tests: readonly TestEntry[];
}>;

/** A run with its test records loaded: what the host returns and what `readRunRecord` reconstructs. */
export type SuiteRun = Omit<RunRecord, "format" | "version" | "tests"> & Readonly<{ tests: readonly TestRecord[] }>;
