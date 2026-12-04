import { immutableSnapshot } from "@openuji/journey-core";

/**
 * `immutableSnapshot` for evidence that is generic in platform data. The copy is frozen and checked as
 * strict JSON as usual; only its static type is kept, because TypeScript cannot reduce `Immutable<T>` over a
 * type parameter. Use it only for the evidence types of this package, which are declared deeply readonly.
 */
export function evidenceSnapshot<T>(value: T): T {
  return immutableSnapshot(value) as T;
}
