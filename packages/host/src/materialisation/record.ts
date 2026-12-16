/**
 * What is stored next to a generated document: what it was generated for, and what every input mode performs of it.
 * The file is named after the content of the document it belongs to, so the two cannot be mixed up.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { optionsObject } from "@journey-mesh/plugin";
import { replaceFile } from "@journey-mesh/plugin/node";
import type { JourneyInputMode, JourneyStep, TransitionPlanOperation } from "@journey-mesh/runner";
import type { Fingerprint } from "./compatibility.js";

const recordFormat = "journey-mesh-materialisation";
const recordVersion = 3;
/** An earlier record still means what it says, unless its path resolves from what version 2 recorded of the application. */
const readableVersions: readonly number[] = [1, 2, recordVersion];

/** How a movement was prepared in one input mode. */
export type MaterialisedOperation = Readonly<{
  operation: string;
  /** Absent when the movement needs no steps, such as typing into the field the user is at already. */
  canonical?: string;
  fallbacks: readonly string[];
  /** Where the policy expects the user, and where the user was observed. */
  expectedStart: string;
  actualPosition: string;
  result: Readonly<{ kind: "performed" }> | Readonly<{ kind: "failed"; message: string; continuedWith: string }>;
}>;
export type MaterialisedInputMode = Readonly<{ id: string; fingerprints: readonly Fingerprint[]; operations: readonly MaterialisedOperation[] }>;
/**
 * The operations of one journey item. Where the application had to be read, the item resolves with what was `acquired`
 * and does what `resolution` digests; compiling without it stops where information is missing.
 */
export type RecordedPath = Readonly<{ journey: string; operations: readonly string[]; acquired?: unknown; resolution?: string }>;
export type MaterialisationRecord = Readonly<{
  format: typeof recordFormat;
  version: number;
  test: string;
  fingerprints: readonly Fingerprint[];
  policies: readonly Readonly<{ executor: string; name: string; version: string; options: unknown }>[];
  /** The operations of every journey item, in order. */
  path: readonly RecordedPath[];
  inputModes: readonly MaterialisedInputMode[];
}>;

/** The generation at a path. `record` is absent for a document that was edited, or not generated. */
export type MaterialisationFile = Readonly<{ document: string; record?: MaterialisationRecord }>;

export const newRecord = (content: Omit<MaterialisationRecord, "format" | "version">): MaterialisationRecord =>
  ({ format: recordFormat, version: recordVersion, ...content });

const recordPath = (path: string, document: string): string => `${path}.${createHash("sha256").update(document).digest("hex")}.json`;

const readIfPresent = (path: string): Promise<string | undefined> => readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined;
  throw error;
});

export async function readMaterialisation(path: string): Promise<MaterialisationFile | undefined> {
  const document = await readIfPresent(path);
  if (document === undefined) return undefined;
  const stored = recordPath(path, document);
  const text = await readIfPresent(stored);
  return { document, ...(text === undefined ? {} : { record: parseRecord(text, stored) }) };
}

/** Whether a path resolves from an accumulated representation, which the model no longer takes. */
const superseded = (path: unknown): boolean => Array.isArray(path) && path.some((item) => typeof item === "object" && item !== null && "representation" in item);

function parseRecord(text: string, path: string): MaterialisationRecord {
  const { format, version, ...record } = optionsObject(JSON.parse(text), path);
  if (format !== recordFormat || typeof version !== "number" || !readableVersions.includes(version) || superseded(record.path)) throw new Error(`${path} was written by another version of journey-mesh; remove it with its document and run journey-mesh materialise again`);
  return { format, version, ...record } as MaterialisationRecord;
}

/**
 * The writes that publish a generation, in order. Between any two of them the previous generation is valid, or the
 * new one is: replacing the document is what commits. A record that is left over belongs to no document.
 */
export function publication(path: string, document: string, record: MaterialisationRecord): readonly (() => Promise<void>)[] {
  const current = recordPath(path, document);
  return [
    () => replaceFile(current, `${JSON.stringify(record, null, 2)}\n`),
    () => replaceFile(path, document),
    async () => {
      const ofDocument = (name: string) => name.startsWith(basename(path)) && /^\.[0-9a-f]{64}\.json$/.test(name.slice(basename(path).length));
      const stale = (await readdir(dirname(path))).filter((name) => ofDocument(name) && name !== basename(current));
      await Promise.all(stale.map((name) => rm(join(dirname(path), name), { force: true })));
    }
  ];
}

/** The operation with the ways that were prepared for one input mode, in the order they were prepared in. */
export function offeredIn(mode: MaterialisedInputMode | undefined, inputModeId: string, operation: TransitionPlanOperation): TransitionPlanOperation {
  const prepared = mode?.operations.find((item) => item.operation === operation.id);
  if (!prepared) throw new Error(`The materialisation has nothing for ${operation.transition.id} in input mode ${inputModeId}; run journey-mesh materialise`);
  if (operation.interaction.kind !== "input") return operation;
  const { materializations, fallbacks = [], ...interaction } = operation.interaction;
  const named = (ids: readonly string[], declared: typeof materializations) => ids.flatMap((id) => declared.filter((item) => item.id === id));
  return {
    ...operation,
    interaction: {
      ...interaction, materializations: named(prepared.canonical ? [prepared.canonical] : [], materializations),
      ...(prepared.fallbacks.length ? { fallbacks: named(prepared.fallbacks, fallbacks) } : {})
    }
  };
}

/** Input modes that choose only among what was prepared for them. */
export const offeringMaterialisation = (inputModes: readonly JourneyInputMode[], { inputModes: prepared }: MaterialisationRecord): readonly JourneyInputMode[] =>
  inputModes.map((inputMode) => ({
    ...inputMode,
    selectInputModality: (operation, context) =>
      inputMode.selectInputModality!(offeredIn(prepared.find(({ id }) => id === inputMode.id), inputMode.id, operation), context)
  }));

/** The materializations a journey item performs, in any input mode. */
export function waysOf(journeyItem: string, { path, inputModes }: Pick<MaterialisationRecord, "path" | "inputModes">): readonly string[] {
  const operations = new Set(path.find(({ journey }) => journey === journeyItem)?.operations);
  return [...new Set(inputModes.flatMap((mode) => mode.operations.filter(({ operation }) => operations.has(operation))
    .flatMap(({ canonical, fallbacks }) => [...(canonical ? [canonical] : []), ...fallbacks])))];
}

/** The steps of every journey item, as a record names them. */
export function pathOf(steps: readonly JourneyStep[]): readonly RecordedPath[] {
  const path = new Map<string, string[]>();
  for (const { segment, id } of steps) {
    const journey = path.get(segment!);
    if (journey) journey.push(id); else path.set(segment!, [id]);
  }
  return [...path].map(([journey, ids]) => ({ journey, operations: ids }));
}
