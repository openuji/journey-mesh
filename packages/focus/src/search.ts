// Bounded structural path search for a model-extension resolver (Stage 7a). Breadth-first over configurations through
// the binding's KernelView: the kernel decides what is offered, permitted and supported, `resolveMove` says what a move
// did, and replay validates every proposed path again. It evaluates no Condition and claims no runtime reachability.
import { UjgCompileError } from "@journey-mesh/model-ujg";
import {
  candidateKey, configurationKey, candidateRef, journeyPath, resolveMove, breadthFirst, type SearchLimit, type SearchLimits,
  type Candidate, type Configuration, type KernelView, type ModelView, type OpenRef, type ProposedStep, type ResolvedMove, type SessionKey
} from "@journey-mesh/model-ujg/extension";

/** The independent arrival every witness starts with, the session it is performed in, and the configuration it opens. */
export type SessionStart = Readonly<{ open: OpenRef; session: SessionKey; opened: Configuration }>;

export type { SearchLimit, SearchLimits };

/** A candidate the search met but could not take, by edge and Journey path of the occurrence that offered it. */
export type BlockedCandidate = Readonly<{ edge: string; source: string; kind: "unsupported" | "denied"; detail: string }>;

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

type SearchState = Evaluated & Readonly<{ matched: boolean }>;
type Applied = Readonly<{ ok: true; evaluated: Evaluated }> | Readonly<{ ok: false; reason: string }>;
type Blockers = Map<string, BlockedCandidate>;

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function compareLists(left: readonly string[], right: readonly string[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = compareText(left[index]!, right[index]!);
    if (order) return order;
  }
  return left.length - right.length;
}

/** Allocation identities are ignored; concrete members, containing scopes and selected entries are preserved. */
export const searchKey = (configuration: Configuration, matched: boolean): string => JSON.stringify([configurationKey(configuration), matched]);

/** The witness tie-break: edge IRI, then the offering occurrence's Journey path, then direction and exited child. */
const orderOf = (configuration: Configuration, candidate: Candidate): readonly string[] => [
  candidate.edge, journeyPath(configuration, candidate.source), candidate.direction ?? "",
  candidate.child === undefined ? "" : journeyPath(configuration, candidate.child), candidateKey(candidate)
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
    if (error instanceof UjgCompileError && error.code === "unsupported-feature") return { ok: false, reason: withoutCode(error) };
    throw error;
  }
}

function block(blocked: Blockers, configuration: Configuration, candidate: Candidate, kind: BlockedCandidate["kind"], detail: string): void {
  const source = journeyPath(configuration, candidate.source);
  const key = JSON.stringify([candidate.edge, source, kind]);
  if (!blocked.has(key)) blocked.set(key, Object.freeze({ edge: candidate.edge, source, kind, detail }));
}

/** Offered candidates the node cannot take: structurally unresolved ones and those the configuration does not permit. */
function recordBlocked(blocked: Blockers, node: Evaluated): void {
  const permitted = new Set(node.permitted.map(candidateKey));
  for (const candidate of node.offered) {
    if (!candidate.resolvable) block(blocked, node.configuration, candidate, "unsupported", candidate.reason ?? "unsupported movement");
    else if (!permitted.has(candidateKey(candidate))) {
      const context = node.pending === undefined ? "" : ` (pending: ${node.pending})`;
      block(blocked, node.configuration, candidate, "denied", `not permitted in this configuration${context}`);
    }
  }
}

const expandable = (node: Evaluated) => node.permitted.filter((candidate) => candidate.resolvable)
  .map((candidate) => ({ candidate, order: orderOf(node.configuration, candidate) }))
  .sort((left, right) => compareLists(left.order, right.order))
  .map((item) => item.candidate);

/**
 * The lexicographically smallest of the shortest paths from `start` that take a step satisfying `isTarget` and then end
 * where nothing is pending: required exit continuations are taken and invocations are completed. Moves are the
 * structurally resolvable ones the kernel permits, anywhere in the opened frame. `isTarget` must depend only on what is invariant
 * under renaming occurrence identities (edges, vertices, Journey paths): the visited key ignores identities, so
 * configurations that differ only by them are searched once.
 */
export function findPath(
  input: Readonly<{ model: ModelView; kernel: KernelView }>,
  start: SessionStart,
  isTarget: (step: ResolvedMove) => boolean,
  limits: SearchLimits
): PathResult {
  const root = { ...evaluate(input.kernel, start.opened), matched: false };
  const blocked: Blockers = new Map();
  const truncated = new Set<SearchLimit>();
  for (const node of breadthFirst<SearchState, Candidate>(root, (state) => searchKey(state.configuration, state.matched), limits)) {
    const { state } = node;
    if (state.matched && state.pending === undefined) {
      const moves = node.path().map((candidate) => ({ move: candidateRef(candidate), session: start.session }));
      return Object.freeze({ found: Object.freeze([{ open: { ...start.open, session: start.session } }, ...moves]) });
    }
    recordBlocked(blocked, state);
    for (const candidate of expandable(state)) {
      const applied = applyMove(input.kernel, state.configuration, candidate);
      if (!applied.ok) { block(blocked, state.configuration, candidate, "unsupported", applied.reason); continue; }
      const matched = state.matched || isTarget(resolveMove(input.model, candidate, state.configuration, applied.evaluated.configuration));
      const limit = node.visit(candidate, { ...applied.evaluated, matched });
      if (limit) truncated.add(limit);
    }
  }
  return Object.freeze({ blocked: Object.freeze([...blocked.values()]), truncated: Object.freeze([...truncated]) });
}
