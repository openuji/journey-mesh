import { resolve, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CompiledTest } from "../compile.js";
import type { LoadedSuiteConfig } from "../config/load.js";
import type { TestConfig } from "../config/schema.js";
import { changedInputs, inputModeFingerprints, testFingerprints } from "./fingerprints.js";
import type { OpenTest } from "./open-test.js";
import { pathOf, readMaterialisation, type MaterialisationFile, type MaterialisationRecord } from "./record.js";

export type AcceptedMaterialisation = Required<MaterialisationFile>;

export const documentPath = (materialisation: string, { path }: Pick<LoadedSuiteConfig, "path">): string => resolve(dirname(path), materialisation);

const remedy = ({ id }: TestConfig) => `run journey-mesh materialise --test ${id}`;

/** The document a test performs. Rejects one that is missing, edited, or generated for anything else than what is configured now. */
export async function acceptMaterialisation(path: string, open: OpenTest): Promise<AcceptedMaterialisation> {
  const { test } = open;
  const file = await readMaterialisation(path);
  if (!file) throw new Error(`There is no materialisation at ${path}; ${remedy(test)}`);
  const { document, record } = file;
  if (!record) throw new Error(`${path} is not as journey-mesh generated it; restore it, or remove it and ${remedy(test)}`);
  if (record.test !== test.id) throw new Error(`${path} was generated for test ${record.test}`);
  const changed = [...changedInputs(record.fingerprints, await testFingerprints(open))];
  for (const mode of test.inputModes) {
    const prepared = record.inputModes.find(({ id }) => id === mode.id);
    if (prepared) changed.push(...changedInputs(prepared.fingerprints, inputModeFingerprints(open, mode)));
  }
  if (changed.length) throw new Error(`The materialisation ${path} is outdated, because ${changed.join(", ")} changed; ${remedy(test)}`);
  return { document, record };
}

/** The plan made from an accepted document performs the path it was generated for. */
export function requireRecordedPath({ plan }: CompiledTest, { path }: MaterialisationRecord, test: TestConfig): void {
  if (!isDeepStrictEqual(pathOf(plan.operations), path)) throw new Error(`The materialisation was generated for another path; ${remedy(test)}`);
}
