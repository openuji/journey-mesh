import { immutableSnapshot } from "@openuji/journey-core";
import type { Contract, InputDeclarations, ResolvedInputs } from "@openuji/journey-plugin";
import type { ServiceOutputRef } from "./config/schema.js";

export type ServiceValues = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
export type ServiceContracts = Readonly<Record<string, Readonly<Record<string, Contract<unknown>>>>>;

/** Pure preflight validation, shared by service and executor references. */
export function validateInputs(plugin: InputDeclarations, refs: Readonly<Record<string, ServiceOutputRef>>, contracts: ServiceContracts, label: string): void {
  for (const name of Object.keys(plugin.inputs ?? {})) if (!Object.hasOwn(refs, name)) throw new Error(`${label}.inputs.${name} is required`);
  for (const [name, ref] of Object.entries(refs)) {
    const expected = plugin.inputs?.[name] ?? plugin.optionalInputs?.[name];
    if (!expected) throw new Error(`${label}.inputs.${name} is not an input of this plugin`);
    const provided = contracts[ref.service]?.[ref.output];
    if (!provided || expected.id !== provided.id) throw new Error(`Invalid or incompatible ${label.startsWith("executors.") ? "executor" : "service"} input ${label}.inputs.${name}`);
  }
}

/** Resolve bound inputs and run any optional consumer contract `parse()` validator. */
export function resolveInputs(
  refs: Readonly<Record<string, ServiceOutputRef>>,
  values: ServiceValues,
  plugin?: InputDeclarations,
  label = "component"
): ResolvedInputs {
  const resolved: Record<string, unknown> = {};
  for (const [name, ref] of Object.entries(refs)) {
    const outputs = values[ref.service];
    if (!outputs || !Object.hasOwn(outputs, ref.output)) throw new Error(`Missing service output ${ref.service}.${ref.output}`);
    const expected = plugin?.inputs?.[name] ?? plugin?.optionalInputs?.[name];
    const value = outputs[ref.output];
    if (expected?.parse) {
      try { resolved[name] = expected.parse(value); }
      catch (error) {
        throw new Error(`Invalid ${label}.inputs.${name} (${expected.id}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    } else {
      resolved[name] = value;
    }
  }
  return immutableSnapshot(resolved);
}
