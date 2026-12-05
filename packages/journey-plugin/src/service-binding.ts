import { immutableSnapshot } from "@openuji/journey-core";
import type { ServiceBinding } from "./plugins.js";

export function serviceBinding(outputs: ServiceBinding["outputs"], provenance?: unknown, access?: readonly string[]): ServiceBinding {
  return immutableSnapshot({ outputs, provenance, access });
}
