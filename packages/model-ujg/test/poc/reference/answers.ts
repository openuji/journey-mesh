// The frozen Stage 9R reference: what the baseline binding answered, recorded before any production change. Capture and
// verification share these functions, and they ask only through the surface Stage 9R keeps: createKernel, resolveMove,
// compileUjgJourneyPlan and the focus package's invocations resolver. How a footprint splits into its direct and
// scheduled parts is the one internal question, so each side supplies its own `FootprintParts`. Verification replays
// stored configurations, so it depends on no PoC implementation.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { focusInvocationsResolver } from "../../../../focus/src/invocations.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, type CompileUjgJourneyPlanOptions } from "../../../src/index.js";
import { buildUjgModel } from "../../../src/model/build.js";
import type { Id, UjgModel } from "../../../src/model/model.js";
import { candidateKey, type Candidate } from "../../../src/semantics/candidates.js";
import type { CompositeOccurrence, Configuration, JourneyOccurrence, OccurrenceId } from "../../../src/semantics/configuration.js";
import type { Footprint } from "../../../src/semantics/footprint.js";
import { asKernelView, createKernel, type SemanticKernel } from "../../../src/semantics/kernel.js";
import { resolveMove } from "../../../src/semantics/walk.js";

export const repository = new URL("../../../../../", import.meta.url);
export const baseline = new URL("./baseline/", import.meta.url);

/** A configuration in its own insertion order, so that a replayed kernel receives the same input. */
export type Stored = Readonly<{ journeys: readonly JourneyOccurrence[]; composites: readonly CompositeOccurrence[]; next: number }>;
export type KernelRecord = Readonly<{
  document: string;
  openings: readonly Readonly<{ entry: Id; answer: unknown }>[];
  configurations: readonly Readonly<{ configuration: Stored; answer: unknown }>[];
}>;
export type PlanRecord = Readonly<{ document: string; journeyId?: Id; answer: unknown }>;
export type SearchRecord = Readonly<{ document: string; journeyId: Id; answer: unknown }>;
/** A candidate's footprint as composed: what the movement itself reads and writes, and what continuations schedule. */
export type FootprintParts = (model: UjgModel, configuration: Configuration, candidate: Candidate) => Readonly<{ direct: Footprint; scheduled: ReadonlySet<OccurrenceId> }>;

export const store = ({ journeys, composites, next }: Configuration): Stored => ({ journeys: [...journeys.values()], composites: [...composites.values()], next });
export const restore = ({ journeys, composites, next }: Stored): Configuration => ({
  journeys: new Map(journeys.map((item) => [item.id, item])), composites: new Map(composites.map((item) => [item.id, item])), next
});

const byId = <T extends Readonly<{ id: string }>>(items: Iterable<T>) => [...items].sort((left, right) => left.id.localeCompare(right.id));
const unordered = ({ journeys, composites, next }: Configuration) => ({ journeys: byId(journeys.values()), composites: byId(composites.values()), next });
const sorted = (values: Iterable<string>) => [...values].sort();

/** JSON as it is stored: absent fields dropped and the checkout location replaced, so records are relocatable. */
export const portable = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value ?? null).replaceAll(repository.href, "<repo>/").replaceAll(fileURLToPath(repository), "<repo>/"));

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
function attempt(run: () => unknown): unknown {
  try { return { value: run() ?? null }; } catch (error) { return { error: message(error) }; }
}

export const modelOf = async (document: string): Promise<UjgModel> => buildUjgModel(await loadUjgDocumentGraph(new URL(document, repository)));

export const openAnswer = (kernel: SemanticKernel, entry: Id): unknown => portable(attempt(() => unordered(kernel.open({ entry }))));

function moveAnswer(model: UjgModel, kernel: SemanticKernel, before: Configuration, candidate: Candidate) {
  const { after, removed, entered, retained, invocationReturn } = resolveMove(model, candidate, before, kernel.apply(before, candidate));
  return { after: unordered(after), removed: sorted(removed), entered: sorted(entered), retained: sorted(retained), invocationReturn };
}

const footprintAnswer = ({ reads, writes }: Footprint) => ({ reads: sorted(reads), writes: sorted(writes) });

function candidateAnswer(model: UjgModel, kernel: SemanticKernel, parts: FootprintParts, configuration: Configuration, candidate: Candidate) {
  return {
    candidate,
    denial: attempt(() => kernel.denialFor(configuration, candidate)),
    footprint: attempt(() => footprintAnswer(kernel.footprint(configuration, candidate))),
    direct: attempt(() => footprintAnswer(parts(model, configuration, candidate).direct)),
    scheduled: attempt(() => sorted(parts(model, configuration, candidate).scheduled)),
    instruction: attempt(() => kernel.instruction(configuration, candidate)),
    move: attempt(() => moveAnswer(model, kernel, configuration, candidate))
  };
}

/** Everything the kernel says about one configuration, exact reason and error strings included. */
export function configurationAnswer(model: UjgModel, kernel: SemanticKernel, parts: FootprintParts, configuration: Configuration): unknown {
  return portable({
    blocker: attempt(() => kernel.completionBlocker(configuration)),
    permitted: attempt(() => kernel.permittedMoves(configuration).map(candidateKey)),
    observable: attempt(() => sorted(kernel.observableLeaves(configuration).map((leaf) => leaf.id))),
    offered: attempt(() => kernel.candidates(configuration).map((candidate) => candidateAnswer(model, kernel, parts, configuration, candidate)))
  });
}

/** The compiled plan of one Scenario selection through the Scenario resolver, replay and lowering, or its diagnostic. */
export async function planAnswer(document: string, journeyId?: Id, options: CompileUjgJourneyPlanOptions = {}): Promise<unknown> {
  try {
    return portable({ value: await compileUjgJourneyPlan(new URL(document, repository), { ...options, ...(journeyId === undefined ? {} : { journeyId }) }) });
  } catch (error) { return portable({ error: message(error) }); }
}

const invocations = "focus/invocations";

/** The structural path search proposals for one Journey and, where it finds them, the plan they compile to. */
export async function searchAnswer(document: string, journeyId: Id): Promise<unknown> {
  const model = await modelOf(document);
  const proposed = portable(attempt(() => focusInvocationsResolver.resolve({ model, kernel: asKernelView(createKernel(model)), selection: journeyId }))) as Readonly<{ value?: unknown }>;
  if (proposed.value === undefined) return { proposed };
  return { proposed, compiled: await planAnswer(document, journeyId, { resolver: { use: invocations }, resolvers: { [invocations]: focusInvocationsResolver } }) };
}

export const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export const records = async <T>(file: string): Promise<readonly T[]> =>
  JSON.parse(gunzipSync(await readFile(new URL(file, baseline))).toString("utf8")) as T[];
