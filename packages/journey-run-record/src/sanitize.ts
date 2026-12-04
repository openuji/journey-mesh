import { jsonSnapshot, type Immutable, type JsonValue } from "@openuji/journey-core";
import type { JourneyRunError, RunResult } from "@openuji/journey-runner";
import type { SuiteRun, TestRecord } from "./types.js";

export type SanitizeOptions = Readonly<{
  /** Exact local filesystem roots known to the host; redacted from persisted errors and rejected in provenance. */
  redactPaths?: readonly string[];
}>;

const maxErrorMessageLength = 2048;

const pemPrivateKeyPattern = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const urlCredentialsPattern = /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;
const authHeaderPattern = /\b(Authorization\s*:\s*)(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const authTokenPattern = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const fileUriPattern = /file:\/\/\/[^\s'"`)\]},;]+/gi;
const windowsPathPattern = /\b[A-Za-z]:\\[^\s'"`)\]},;]+/g;

const forbiddenProvenanceKeys = new Set([
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "privatekey",
  "authorization",
  "cookie",
  "credentials",
  "connectionstring",
  "envfile",
  "ownershipfile",
  "composefiles",
  "socketpath",
  "localpath",
  "workdir",
  "directory"
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedRedactPaths(options?: SanitizeOptions): readonly string[] {
  const unique = new Set<string>();
  for (const raw of options?.redactPaths ?? []) {
    const trimmed = raw.trim().replace(/[\\/]+$/, "");
    if (trimmed.length > 1) unique.add(trimmed);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

/** Redact host-known local roots and unambiguous credentials/URIs, and bound error length. */
export function sanitizeMessage(message: string, options?: SanitizeOptions): string {
  let clean = message;
  for (const root of normalizedRedactPaths(options)) {
    const pattern = new RegExp(`${escapeRegExp(root)}[^\\s'"\`\\])},;]*`, "g");
    clean = clean.replace(pattern, "[path]");
  }
  clean = clean
    .replace(pemPrivateKeyPattern, "[redacted-key]")
    .replace(urlCredentialsPattern, "$1[redacted]@")
    .replace(authHeaderPattern, "$1[redacted]")
    .replace(authTokenPattern, "$1 [redacted]")
    .replace(fileUriPattern, "[path]")
    .replace(windowsPathPattern, "[path]");
  if (clean.length > maxErrorMessageLength) {
    return `${clean.slice(0, maxErrorMessageLength)}… [truncated]`;
  }
  return clean;
}

/** Publishable run-record error: never persists stack traces, redacts credentials/local roots, and bounds length. */
export function sanitizeRunError(error: JourneyRunError, options?: SanitizeOptions): JourneyRunError {
  return Object.freeze({
    name: error.name,
    message: sanitizeMessage(error.message, options)
  });
}

const credentialCheckPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/,
  /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/i,
  /\b(Authorization\s*:\s*)(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/i,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/
] as const;

function checkProvenanceString(value: string, path: string, roots: readonly string[]): void {
  if (credentialCheckPatterns.some((pattern) => pattern.test(value))) {
    throw new Error(`${path} must not contain credentials or private keys`);
  }
  if (value.startsWith("/") || /^file:\/\/\//i.test(value) || /^[A-Za-z]:\\/.test(value)) {
    throw new Error(`${path} must not contain absolute local filesystem paths`);
  }
  for (const root of roots) {
    if (value.includes(root)) throw new Error(`${path} must not contain local runtime paths`);
  }
}

function walkProvenance(value: JsonValue, path: string, roots: readonly string[]): void {
  if (typeof value === "string") {
    checkProvenanceString(value, path, roots);
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) walkProvenance(value[index]!, `${path}[${index}]`, roots);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (forbiddenProvenanceKeys.has(normalizeKey(key))) {
        throw new Error(`${path}.${key} uses a forbidden secret or runtime-path key`);
      }
      walkProvenance(entry, `${path}.${key}`, roots);
    }
  }
}

/** Verify provenance is strict JSON and carries no forbidden secret/path keys, credentials, or absolute paths. */
export function assertPublishableProvenance(
  value: unknown,
  label = "provenance",
  options?: SanitizeOptions
): Immutable<JsonValue> {
  const snapshot = jsonSnapshot(value, label) as Immutable<JsonValue>;
  walkProvenance(snapshot as JsonValue, label, normalizedRedactPaths(options));
  return snapshot;
}

function sanitizeOutcome<T extends { readonly kind: "passed" } | { readonly kind: "failed"; readonly error: JourneyRunError }>(
  outcome: T,
  options?: SanitizeOptions
): T {
  if (outcome.kind === "passed") return outcome;
  return Object.freeze({ kind: "failed", error: sanitizeRunError(outcome.error, options) }) as T;
}

function sanitizeResult(result: RunResult, options?: SanitizeOptions): RunResult {
  const sanitizeList = (list: readonly JourneyRunError[]) => list.map((error) => sanitizeRunError(error, options));
  return {
    ...result,
    resourceDisposition: result.resourceDisposition.kind === "released"
      ? result.resourceDisposition
      : { kind: "unknown", errors: sanitizeList(result.resourceDisposition.errors) },
    assessments: result.assessments.map((assessment) =>
      assessment.kind === "failed"
        ? { ...assessment, error: sanitizeRunError(assessment.error, options) }
        : assessment
    ),
    executions: result.executions.map((execution) => ({
      ...execution,
      outcome: sanitizeOutcome(execution.outcome, options)
    })),
    evidence: {
      executions: result.evidence.executions.map((execution) => ({
        ...execution,
        operations: execution.operations.map((operation) => ({
          ...operation,
          outcome: sanitizeOutcome(operation.outcome, options)
        }))
      }))
    },
    errors: sanitizeList(result.errors),
    ...(result.observerErrors !== undefined ? { observerErrors: sanitizeList(result.observerErrors) } : {})
  };
}

/** Sanitize every persisted error in a test record before publication. */
export function sanitizeTestRecord(test: TestRecord, options?: SanitizeOptions): TestRecord {
  return jsonSnapshot({
    ...test,
    result: sanitizeResult(test.result, options),
    observers: test.observers.map((output) => ({
      ...output,
      errors: output.errors.map((error) => ({ name: error.name, message: sanitizeMessage(error.message, options) }))
    })),
    observerErrors: test.observerErrors.map((error) => sanitizeRunError(error, options))
  }, `tests.${test.id}`) as TestRecord;
}

/** Sanitize errors and validate provenance across a SuiteRun at the publication boundary. */
export function sanitizeSuiteRun(run: SuiteRun, options?: SanitizeOptions): SuiteRun {
  const provenance = assertPublishableProvenance(run.provenance, "provenance", options) as Readonly<Record<string, unknown>>;
  return jsonSnapshot({
    ...run,
    errors: run.errors.map((error) => sanitizeRunError(error, options)),
    provenance,
    tests: run.tests.map((test) => sanitizeTestRecord(test, options))
  }, "run") as SuiteRun;
}
