/** Invalid configuration: nothing was started. `testIds` lists the tests that could be selected instead. */
export class JourneyConfigError extends Error {
  override name = "JourneyConfigError";
  readonly testId?: string;
  readonly testIds: readonly string[];

  constructor(message: string, context: { testId?: string; testIds?: readonly string[] } = {}) {
    super(message);
    this.testId = context.testId;
    this.testIds = Object.freeze([...(context.testIds ?? [])]);
  }
}

/** A failed preflight as a configuration error. One that names its alternatives already stays as it is. */
export function asConfigError(error: unknown, context: { testId?: string; testIds: readonly string[] }): JourneyConfigError {
  if (error instanceof JourneyConfigError && error.testIds.length) return error;
  return new JourneyConfigError(error instanceof Error ? error.message : "Invalid journey test configuration", context);
}
