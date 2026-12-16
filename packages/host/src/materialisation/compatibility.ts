// Compatibility fingerprints and acceptance rules for generated Operability documents.
// Each input is recorded as a digest under a human-readable name so stale inputs are named without storing values.
import { immutableSnapshot } from "@journey-mesh/core";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ModelMaterialisation } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";
import type { JourneyStep } from "@journey-mesh/runner";
import type { ExecutorRecipe, PreparedFixtures } from "../assemble.js";
import { sourceOf, type Segment } from "../compile.js";
import { interpolate, type LoadedSuiteConfig } from "../config/load.js";
import type { InputModeConfig, TestConfig } from "../config/schema.js";
import type { LoadedEnvironment, LoadedPlugin, LoadedServicePlugin } from "../plugins/loader.js";
import type { LoadedService } from "../services.js";
import { pathOf, readMaterialisation, type MaterialisationFile, type MaterialisationRecord } from "./record.js";

export type Fingerprint = Readonly<{ name: string; digest: string }>;
export type AcceptedMaterialisation = Required<MaterialisationFile>;

export const documentPath = (materialisation: string, { path }: Pick<LoadedSuiteConfig, "path">): string =>
  resolve(dirname(path), materialisation);

const remedy = ({ id }: TestConfig) => `run journey-mesh materialise --test ${id}`;
const fingerprint = (name: string, value: unknown): Fingerprint => ({ name, digest: digestOf(immutableSnapshot(value)) });

/** The names of the inputs that differ from what was recorded, including added or removed inputs. */
export function changedInputs(recorded: readonly Fingerprint[], current: readonly Fingerprint[]): readonly string[] {
  const digests = (items: readonly Fingerprint[]) => new Map(items.map(({ name, digest }) => [name, digest]));
  const [before, now] = [digests(recorded), digests(current)];
  return [...new Set([...before.keys(), ...now.keys()])].filter((name) => before.get(name) !== now.get(name));
}

/** Model and journey-level inputs checked before deciding whether a stored document can be compiled. */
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

/** Executor, client, service and environment inputs of a test. */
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

export type FingerprintableTest = Readonly<{
  test: TestConfig;
  loaded: LoadedSuiteConfig;
  model: ModelMaterialisation;
  executors: readonly ExecutorRecipe[];
  services: readonly LoadedService[];
  fixtures: Pick<PreparedFixtures, "environment">;
}>;

/** All inputs shared across every input mode of a test. */
export const testFingerprints = async (bound: FingerprintableTest): Promise<readonly Fingerprint[]> => [
  ...await documentFingerprints(bound.test, bound.loaded, bound.model),
  ...await componentFingerprints(bound.executors, bound.services, bound.fixtures.environment)
];

/** The inputs of one input mode: which modality selector and parsed settings each journey uses. */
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

/** Reject an existing file that was not generated by journey-mesh or belongs to another test. */
export function requireOwnedMaterialisation(path: string, file: MaterialisationFile, testId: string, untrackedHint: string): AcceptedMaterialisation {
  const { document, record } = file;
  if (!record) throw new Error(`${path} ${untrackedHint}`);
  if (record.test !== testId) throw new Error(`${path} was generated for test ${record.test}`);
  return { document, record };
}

/** Never replaces a file that it did not generate for the same test. */
export async function requireOwnTarget(path: string, testId: string): Promise<void> {
  const existing = await readMaterialisation(path);
  if (existing) requireOwnedMaterialisation(path, existing, testId, "exists and is not as journey-mesh generated it; restore it, remove it or name another path");
}

/** Check whether the recorded document-level fingerprints still match `current`. */
export function documentFingerprintsMatch(record: MaterialisationRecord, current: readonly Fingerprint[]): boolean {
  const names = new Set(current.map(({ name }) => name));
  return changedInputs(record.fingerprints.filter(({ name }) => names.has(name)), current).length === 0;
}

/** Reject a materialisation that is missing, edited, foreign, or outdated relative to the current configuration. */
export function acceptMaterialisationFile(
  path: string,
  file: MaterialisationFile | undefined,
  test: TestConfig,
  currentFingerprints: readonly Fingerprint[],
  modeFingerprints: (mode: InputModeConfig) => readonly Fingerprint[]
): AcceptedMaterialisation {
  if (!file) throw new Error(`There is no materialisation at ${path}; ${remedy(test)}`);
  const accepted = requireOwnedMaterialisation(path, file, test.id, `is not as journey-mesh generated it; restore it, or remove it and ${remedy(test)}`);
  const { record } = accepted;
  const changed = [...changedInputs(record.fingerprints, currentFingerprints)];
  for (const mode of test.inputModes) {
    const prepared = record.inputModes.find(({ id }) => id === mode.id);
    if (prepared) changed.push(...changedInputs(prepared.fingerprints, modeFingerprints(mode)));
  }
  if (changed.length) throw new Error(`The materialisation ${path} is outdated, because ${changed.join(", ")} changed; ${remedy(test)}`);
  return accepted;
}

/** Verify the accepted document performs the exact ordered path it was generated for. */
export function requireRecordedPath(steps: readonly JourneyStep[], { path }: MaterialisationRecord, test: TestConfig): void {
  if (!isDeepStrictEqual(pathOf(steps), path.map(({ journey, operations }) => ({ journey, operations })))) throw new Error(`The materialisation was generated for another path; ${remedy(test)}`);
}

/** Verify that the model, given what was recorded of the application's members, resolves each journey item to what it did. */
export function requireRecordedResolution(segments: ReadonlyMap<string, Segment>, { path }: MaterialisationRecord, test: TestConfig): void {
  for (const { journey, resolution } of path) {
    if (resolution !== undefined && segments.get(journey)?.references?.resolution !== resolution) {
      throw new Error(`The materialisation was generated for another resolution of journey ${journey}; ${remedy(test)}`);
    }
  }
}
