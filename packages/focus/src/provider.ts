// Compile-side focus-restore check provider (UJG-aware, platform-independent).
// Pairs every invocation return with its invoking move in the same proposal and session instance, failing closed if unmatched.
import type { CheckProvider, ModelView, MoveRef, ProposedCheck, ResolvedPathMove, ResolvedPathView } from "@journey-mesh/model-ujg/extension";
import { focusRestoreCheckKind } from "./kind.js";

function isMatchingInvocation(
  candidate: ResolvedPathMove,
  returnMove: ResolvedPathMove,
  matched: ReadonlySet<MoveRef>,
  model: ModelView
): boolean {
  const returned = returnMove.invocationReturn!;
  return !matched.has(candidate.ref)
    && candidate.proposalIndex === returnMove.proposalIndex
    && candidate.sessionInstance === returnMove.sessionInstance
    && candidate.edge === returned.edge
    && candidate.sourceVertex === returned.source
    && model.entryTransitions.get(candidate.edge)?.kind === "invoking";
}

function findInvokingMove(
  moves: readonly ResolvedPathMove[],
  returnIndex: number,
  matched: ReadonlySet<MoveRef>,
  model: ModelView
): ResolvedPathMove {
  const returnMove = moves[returnIndex]!;
  for (let index = returnIndex - 1; index >= 0; index--) {
    const candidate = moves[index]!;
    if (isMatchingInvocation(candidate, returnMove, matched, model)) return candidate;
  }
  const returned = returnMove.invocationReturn!;
  throw new Error(`Invocation return ${returnMove.edge} (${returnMove.ref}) has no matching invoking move for ${returned.edge} at ${returned.source}`);
}

/**
 * Whether the return releases an exit continuation. A pending continuation is taken before any other movement, so one
 * right after a return was held back by that invocation's retention: it leaves a CompositeState around the resumed
 * source, and no stable configuration shows that source again.
 */
function releasesContinuation(moves: readonly ResolvedPathMove[], returnIndex: number, model: ModelView): boolean {
  const returnMove = moves[returnIndex]!;
  const next = moves.slice(returnIndex + 1)
    .find((move) => move.proposalIndex === returnMove.proposalIndex && move.sessionInstance === returnMove.sessionInstance);
  return next !== undefined && model.transitions.get(next.edge)?.fromExit !== undefined;
}

function checkLabel(returnMove: ResolvedPathMove, invoking: ResolvedPathMove, model: ModelView): string {
  const returnName = model.transitions.get(returnMove.edge)?.label ?? returnMove.edge;
  const invokeName = model.entryTransitions.get(invoking.edge)?.label ?? invoking.edge;
  return `Focus returns after ${returnName} to ${invokeName}`;
}

/** Pure check provider declaring a focus-restore check after every invocation return whose resumed source stays. */
export const focusRestoreCheckProvider: CheckProvider = Object.freeze({
  checks(path: ResolvedPathView, model: ModelView): readonly ProposedCheck[] {
    const matched = new Set<MoveRef>();
    const proposed: ProposedCheck[] = [];
    for (let index = 0; index < path.moves.length; index++) {
      const move = path.moves[index]!;
      if (!move.invocationReturn) continue;
      const invoking = findInvokingMove(path.moves, index, matched, model);
      matched.add(invoking.ref);
      if (releasesContinuation(path.moves, index, model)) continue;
      proposed.push(Object.freeze({
        kind: focusRestoreCheckKind,
        after: move.ref,
        target: invoking.ref,
        label: checkLabel(move, invoking, model)
      }));
    }
    return Object.freeze(proposed);
  }
});
