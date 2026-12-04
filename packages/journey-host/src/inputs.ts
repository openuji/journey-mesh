import { immutableSnapshot } from "@openuji/journey-core";
import { assertContract, type Contract, type InputDeclarations, type ResolvedInputs } from "@openuji/journey-plugin";
import type { ServiceOutputRef } from "./config/schema.js";

export type ServiceValues = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
export type ServiceContracts = Readonly<Record<string, Readonly<Record<string, Contract<unknown>>>>>;

/** Pure preflight validation, shared by service and executor references. */
export function validateInputs(plugin: InputDeclarations, refs: Readonly<Record<string, ServiceOutputRef>>, contracts: ServiceContracts, label: string): void {
  for (const name of Object.keys(plugin.inputs ?? {})) if (!Object.hasOwn(refs, name)) throw new Error(`${label}.inputs.${name} is required`);
  for (const [name, ref] of Object.entries(refs)) {
    const rawExpected = plugin.inputs?.[name] ?? plugin.optionalInputs?.[name];
    if (!rawExpected) throw new Error(`${label}.inputs.${name} is not an input of this plugin`);
    const expected = assertContract(rawExpected, `${label}.inputs.${name}`);
    const rawProvided = contracts[ref.service]?.[ref.output];
    if (!rawProvided) throw new Error(`Invalid or incompatible ${label.startsWith("executors.") ? "executor" : "service"} input ${label}.inputs.${name}`);
    const provided = assertContract(rawProvided, `services.${ref.service}.outputs.${ref.output}`);
    if (expected.id !== provided.id) throw new Error(`Invalid or incompatible ${label.startsWith("executors.") ? "executor" : "service"} input ${label}.inputs.${name}`);
  }
}

/** Resolve and validate every bound input against the consumer's declared Contract.parse(). */
export function resolveInputs(
  plugin: InputDeclarations,
  refs: Readonly<Record<string, ServiceOutputRef>>,
  values: ServiceValues,
  label = "component"
): ResolvedInputs {
  const resolved: Record<string, unknown> = {};
  for (const [name, ref] of Object.entries(refs)) {
    const outputs = values[ref.service];
    if (!outputs || !Object.hasOwn(outputs, ref.output)) throw new Error(`Missing service output ${ref.service}.${ref.output}`);
    const expected = assertContract(plugin.inputs?.[name] ?? plugin.optionalInputs?.[name], `${label}.inputs.${name}`);
    try {
      resolved[name] = expected.parse(outputs[ref.output]);
    } catch (error) {
      throw new Error(`Invalid ${label}.inputs.${name} (${expected.id}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return immutableSnapshot(resolved);
}
