/**
 * What a generated document depends on besides the pages. Each input is kept as a digest under a name for people, so
 * that a changed one can be pointed out and no configured value is stored.
 */
import { immutableSnapshot } from "@journey-mesh/core";
import type { ModelMaterialisation } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";
import type { ExecutorRecipe } from "../assemble.js";
import { sourceOf } from "../compile.js";
import { interpolate, type LoadedSuiteConfig } from "../config/load.js";
import type { InputModeConfig, TestConfig } from "../config/schema.js";
import type { LoadedEnvironment, LoadedPlugin, LoadedServicePlugin } from "../plugins/loader.js";
import type { LoadedService } from "../services.js";
import type { OpenTest } from "./open-test.js";

export type Fingerprint = Readonly<{ name: string; digest: string }>;

const fingerprint = (name: string, value: unknown): Fingerprint => ({ name, digest: digestOf(immutableSnapshot(value)) });

/** The names of the inputs that are not as recorded, also of those that were added or removed. */
export function changedInputs(recorded: readonly Fingerprint[], current: readonly Fingerprint[]): readonly string[] {
  const digests = (items: readonly Fingerprint[]) => new Map(items.map(({ name, digest }) => [name, digest]));
  const [before, now] = [digests(recorded), digests(current)];
  return [...new Set([...before.keys(), ...now.keys()])].filter((name) => before.get(name) !== now.get(name));
}

/** The model and journey-level inputs of a test: checked before deciding whether a stored document can be compiled. */
export async function documentFingerprints(test: TestConfig, { config, path, env }: LoadedSuiteConfig, model: ModelMaterialisation): Promise<readonly Fingerprint[]> {
  const fingerprints = [
    fingerprint("the order of the journeys", test.journeys.map(({ id }) => id)),
    fingerprint("the model", [model.version, interpolate(config.model, env, "model")])
  ];
  for (const item of test.journeys) fingerprints.push(
    fingerprint(`the source of journey ${item.id}`, await model.digest(sourceOf(item, path, env))),
    fingerprint(`the selection of journey ${item.id}`, item.select),
    fingerprint(`the resolver of journey ${item.id}`, item.resolver ?? null),
    fingerprint(`the executor of journey ${item.id}`, item.executor)
  );
  return fingerprints;
}

/** The executor, client, service and environment inputs of a test. */
export async function componentFingerprints(
  executors: readonly ExecutorRecipe[], services: readonly LoadedService[], environment: LoadedEnvironment | undefined
): Promise<readonly Fingerprint[]> {
  const fingerprints: Fingerprint[] = [];
  for (const executor of executors) {
    const { policy, platform } = executor.component.materialisation!.inputs;
    fingerprints.push(
      fingerprint(`the policy of executor ${executor.name}`, policy),
      ...Object.entries(platform).map(([name, value]) => fingerprint(`the ${name} of executor ${executor.name}`, value ?? null))
    );
    if (executor.client) fingerprints.push(await structure(`the client of executor ${executor.name}`, executor.client));
  }
  for (const { key, component } of services) fingerprints.push(await structure(`service ${key}`, component));
  if (environment) fingerprints.push(await structure("the environment", environment));
  return fingerprints;
}

/** The inputs that every input mode of a test shares. */
export const testFingerprints = async (open: OpenTest): Promise<readonly Fingerprint[]> => [
  ...await documentFingerprints(open.test, open.loaded, open.model),
  ...await componentFingerprints(open.executors, open.services, open.fixtures.environment)
];

/** The inputs of one input mode: how it chooses in every journey. */
export const inputModeFingerprints = (
  { config, env }: LoadedSuiteConfig, selectorRecipes: ReadonlyMap<string, LoadedPlugin<"modality-selector">>, { id, journeys }: InputModeConfig
): readonly Fingerprint[] =>
  Object.entries(journeys).map(([journey, selector]) => fingerprint(`the modality selector of journey ${journey} in input mode ${id}`, [
    interpolate(config.modalitySelectors[selector].use, env, `modalitySelectors.${selector}.use`), selectorRecipes.get(selector)!.settings
  ]));

async function structure(name: string, { plugin, settings }: LoadedPlugin<"client"> | LoadedServicePlugin | LoadedEnvironment): Promise<Fingerprint> {
  if (!plugin.structureInputs) throw new Error(`The plugin of ${name} does not declare structureInputs, so nothing tells when its settings make a materialisation outdated`);
  return fingerprint(name, await plugin.structureInputs(settings));
}
