// Bounded structural path search for a model-extension resolver (Stage 7a). Breadth-first over configurations through
// the binding's KernelView: the kernel decides what is offered, permitted and supported, `resolveMove` says what a move
// did, and replay validates every proposed path again. It evaluates no Condition and claims no runtime reachability.
import { UjgCompileError } from "@journey-mesh/model-ujg";
import {
  candidateKey, candidateRef, journeyPath, resolveMove,
  type Candidate, type Configuration, type KernelView, type ModelView, type OpenPosition, type OpenRef, type ProposedStep, type ResolvedMove, type SessionKey
} from "@journey-mesh/model-ujg/extension";

/** The independent arrival every witness starts with, and the session it is performed in. */
export type SessionStart = Readonly<{ open: OpenRef; session: SessionKey; position?: OpenPosition }>;

/** `maxDepth` counts applied movements; `maxConfigurations` counts distinct visited search keys, the start included. */
export type SearchLimits = Readonly<{ maxDepth: number; maxConfigurations: number }>;

/** A candidate the search met but could not take, by edge and Journey path of the occurrence that offered it. */
export type BlockedCandidate = Readonly<{ edge: string; source: string; kind: "unsupported" | "denied"; detail: string; concrete?: Candidate["concrete"]; direction?: Candidate["direction"] }>;

export type SearchLimit = "depth" | "configurations";

/**
 * A shortest witness, or why none was found. An empty `truncated` means the search exhausted every configuration it
 * could reach; otherwise a limit kept out at least one configuration not yet visited, and reachability is not established.
 */
export type PathResult =
  | Readonly<{ found: readonly ProposedStep[] }>
  | Readonly<{ blocked: readonly BlockedCandidate[]; truncated: readonly SearchLimit[] }>;

type Evaluated = Readonly<{
  configuration: Configuration;
  offered: readonly Candidate[];
  permitted: readonly Candidate[];
  /** The description of what keeps the configuration from being a clean endpoint, if anything does. */
  pending?: string;
}>;

type SearchNode = Evaluated & Readonly<{ matched: boolean; depth: number; previous?: SearchNode; candidate?: Candidate }>;

type Applied = Readonly<{ ok: true; evaluated: Evaluated }> | Readonly<{ ok: false; reason: string }>;

type Search = Readonly<{
  model: ModelView;
  kernel: KernelView;
  isTarget: (step: ResolvedMove) => boolean;
  limits: SearchLimits;
  queue: SearchNode[];
  visited: Set<string>;
  blocked: Map<string, BlockedCandidate>;
  truncated: Set<SearchLimit>;
}>;

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function compareLists(left: readonly string[], right: readonly string[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = compareText(left[index]!, right[index]!);
    if (order) return order;
  }
  return left.length - right.length;
}

const sortedTuples = (tuples: readonly (readonly (string | null)[])[]) =>
  tuples.map((tuple) => JSON.stringify(tuple)).sort();

/**
 * The visited key: the configuration with occurrence identities replaced by Journey paths, which carry every relation
 * the kernel reads (parent scope and Journey, children, invoking source). Equal keys of configurations whose Journey
 * paths are unique carry the same scoped Surface addresses, including retained owners and invokers, when concretely
 * bound. Fresh allocation is never progress. Unique paths are asserted.
 */
export function searchKey(configuration: Configuration, matched: boolean): string {
  const paths = new Set<string>();
  const journeys = [...configuration.journeys.values()].map((occurrence) => {
    const path = journeyPath(configuration, occurrence.id);
    if (paths.has(path)) throw new UjgCompileError("unsupported-feature", `Journey path ${path} is current twice; the search cannot tell its occurrences apart`);
    paths.add(path);
    const tuple = [path, occurrence.vertex, occurrence.entry, occurrence.status, occurrence.invokedFrom?.edge ?? null];
    const instance = configuration.stays?.[occurrence.vertexOccurrence];
    if (instance) tuple.push(...instance);
    return tuple;
  });
  const composites = [...configuration.composites.values()].map((composite) =>
    [composite.parentJourney === undefined ? null : journeyPath(configuration, composite.parentJourney), composite.composite]);
  return JSON.stringify({ journeys: sortedTuples(journeys), composites: sortedTuples(composites), matched });
}

/** The witness tie-break uses edge, Journey path, direction and exited child, then the exact concrete offer for ties. */
const orderOf = (configuration: Configuration, candidate: Candidate): readonly string[] => [
  candidate.edge, journeyPath(configuration, candidate.source), candidate.direction ?? "",
  candidate.child === undefined ? "" : journeyPath(configuration, candidate.child),
  candidate.concrete ? candidateKey(candidate) : ""
];

function evaluate(kernel: KernelView, configuration: Configuration): Evaluated {
  const pending = kernel.completionBlocker(configuration)?.description;
  return { configuration, offered: kernel.candidates(configuration), permitted: kernel.permittedMoves(configuration), ...(pending === undefined ? {} : { pending }) };
}

const withoutCode = (error: UjgCompileError) => error.message.startsWith(`${error.code}: `) ? error.message.slice(error.code.length + 2) : error.message;

/**
 * Applies and evaluates one move at the KernelView boundary, where supported-subset limits of scope activation and of
 * the resulting configuration are reported by throwing `unsupported-feature`. Every other error propagates.
 */
function applyMove(kernel: KernelView, configuration: Configuration, candidate: Candidate): Applied {
  try {
    return { ok: true, evaluated: evaluate(kernel, kernel.apply(configuration, candidate)) };
  } catch (error) {
    if (error instanceof UjgCompileError && error.isUnsupportedFeature) return { ok: false, reason: withoutCode(error) };
    throw error;
  }
}

function block(search: Search, configuration: Configuration, candidate: Candidate, kind: BlockedCandidate["kind"], detail: string): void {
  const source = journeyPath(configuration, candidate.source);
  const { edge, direction, concrete } = candidate;
  const key = JSON.stringify([edge, source, kind, concrete && [direction, concrete.from, concrete.to]]);
  if (!search.blocked.has(key)) search.blocked.set(key, Object.freeze({ edge, source, kind, detail, ...(concrete && { concrete, direction }) }));
}

/** Offered candidates the node cannot take: unsupported ones, and supported ones the configuration does not permit. */
function recordBlocked(search: Search, node: SearchNode): void {
  const permitted = new Set(node.permitted.map(candidateKey));
  for (const candidate of node.offered) {
    if (!candidate.supported) block(search, node.configuration, candidate, "unsupported", candidate.reason ?? "unsupported movement");
    else if (!permitted.has(candidateKey(candidate))) {
      const context = node.pending === undefined ? "" : ` (pending: ${node.pending})`;
      block(search, node.configuration, candidate, "denied", `not permitted in this configuration${context}`);
    }
  }
}

const expandable = (node: SearchNode) => node.permitted.filter((candidate) => candidate.supported)
  .map((candidate) => ({ candidate, order: orderOf(node.configuration, candidate) }))
  .sort((left, right) => compareLists(left.order, right.order))
  .map((item) => item.candidate);

/** The limit that keeps a new configuration reached from `node` out of the search, if one does. */
function limitReached(search: Search, node: SearchNode): SearchLimit | undefined {
  if (node.depth >= search.limits.maxDepth) return "depth";
  if (search.visited.size >= search.limits.maxConfigurations) return "configurations";
  return undefined;
}

/** Takes one move: its configuration is queued when new and within the limits; a limit counts only for a new one. */
function expand(search: Search, node: SearchNode, candidate: Candidate): void {
  const applied = applyMove(search.kernel, node.configuration, candidate);
  if (!applied.ok) return block(search, node.configuration, candidate, "unsupported", applied.reason);
  const after = applied.evaluated.configuration;
  const matched = node.matched || search.isTarget(resolveMove(search.model, candidate, node.configuration, after));
  const key = searchKey(after, matched);
  if (search.visited.has(key)) return;
  const limit = limitReached(search, node);
  if (limit) return void search.truncated.add(limit);
  search.visited.add(key);
  search.queue.push({ ...applied.evaluated, matched, depth: node.depth + 1, previous: node, candidate });
}

function witness(start: SessionStart, node: SearchNode): readonly ProposedStep[] {
  const moves: ProposedStep[] = [];
  for (let current: SearchNode | undefined = node; current?.candidate; current = current.previous) {
    moves.push({ move: candidateRef(current.candidate), session: start.session });
  }
  return Object.freeze([{ open: { ...start.open, session: start.session } }, ...moves.reverse()]);
}

/**
 * The lexicographically smallest of the shortest paths from `start` that take a step satisfying `isTarget` and then end
 * where nothing is pending: required exit continuations are taken and invocations are completed. Moves are the
 * supported ones the kernel permits, anywhere in the opened frame. `isTarget` must depend only on what is invariant
 * under renaming occurrence identities (edges, vertices, Journey paths): the visited key ignores identities, so
 * configurations that differ only by them are searched once.
 */
export function findPath(
  input: Readonly<{ model: ModelView; kernel: KernelView }>,
  start: SessionStart,
  isTarget: (step: ResolvedMove) => boolean,
  limits: SearchLimits
): PathResult {
  const root: SearchNode = { ...evaluate(input.kernel, input.kernel.open(start.open, start.position)), matched: false, depth: 0 };
  const search: Search = {
    ...input, isTarget, limits, queue: [root], visited: new Set([searchKey(root.configuration, false)]), blocked: new Map(), truncated: new Set()
  };
  for (let index = 0; index < search.queue.length; index++) {
    const node = search.queue[index]!;
    if (node.matched && node.pending === undefined) return Object.freeze({ found: witness(start, node) });
    recordBlocked(search, node);
    for (const candidate of expandable(node)) expand(search, node, candidate);
  }
  return Object.freeze({ blocked: Object.freeze([...search.blocked.values()]), truncated: Object.freeze([...search.truncated]) });
}
