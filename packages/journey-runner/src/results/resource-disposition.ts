import type { JourneyRunError } from "../errors.js";
import type { ResourceDisposition } from "./contracts.js";

export const releasedResources: ResourceDisposition = Object.freeze({ kind: "released" });

export function unknownResources(errors: readonly JourneyRunError[]): ResourceDisposition {
  return Object.freeze({ kind: "unknown", errors: Object.freeze(errors.map((error) => Object.freeze({ ...error }))) });
}

export function combineResourceDispositions(...items: readonly ResourceDisposition[]): ResourceDisposition {
  const unknown = items.filter((item) => item.kind === "unknown");
  return unknown.length ? unknownResources(unknown.flatMap((item) => item.errors)) : releasedResources;
}
