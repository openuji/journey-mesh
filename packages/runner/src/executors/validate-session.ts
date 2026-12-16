import type { JourneyExecutorSession } from "./contracts.js";

const requiredSessionMethods = [
  "start",
  "openEntry",
  "assertState",
  "performTransition",
  "recordControlFlow"
] as const;

const optionalSessionMethods = ["confirmState", "close"] as const satisfies readonly (keyof JourneyExecutorSession)[];

/** Enforce the executor session protocol at runtime before registering cleanup or starting execution. */
export function assertExecutorSession(value: unknown, executorName: string): JourneyExecutorSession {
  if (!value || typeof value !== "object") {
    throw new Error(`Executor ${executorName} createSession() must return an object`);
  }
  const record = value as Record<string, unknown>;
  for (const method of requiredSessionMethods) {
    if (typeof record[method] !== "function") {
      throw new Error(`Executor ${executorName} session is missing required method ${method}()`);
    }
  }
  for (const method of optionalSessionMethods) {
    if (record[method] !== undefined && typeof record[method] !== "function") {
      throw new Error(`Executor ${executorName} session ${method} property must be a function`);
    }
  }
  return value as JourneyExecutorSession;
}
