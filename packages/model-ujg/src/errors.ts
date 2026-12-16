// How the binding refuses a document or a feature, and the immutable copies it hands out. Every module may use it.
import { immutableSnapshot } from "@journey-mesh/core";

export class UjgCompileError extends Error {
  constructor(readonly code: "invalid-document" | "unsupported-feature" | "unsupported-version" | "import-error", message: string, options?: ErrorOptions) {
    super(`${code}: ${message}`, options);
    this.name = "UjgCompileError";
  }
}

/** Whether untrusted input is a record that its fields can be read from. */
export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export function invalid(message: string): never { throw new UjgCompileError("invalid-document", message); }
export function unsupported(message: string): never { throw new UjgCompileError("unsupported-feature", message); }
export function snapshot<T>(value: T): T {
  return immutableSnapshot(value) as T;
}
