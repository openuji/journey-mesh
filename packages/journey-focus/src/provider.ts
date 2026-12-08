// Compile-side focus-restore check provider (UJG-aware, platform-independent).
// Pairs every invocation return with its invoking move in the same proposal and session instance, failing closed if unmatched.
import type { CheckProvider, ModelView, MoveRef, ProposedCheck, ResolvedPathMove, ResolvedPathView, SessionKey } from "@openuji/journey-model-ujg/extension";
import { focusRestoreCheckKind } from "./kind.js";

const sameSession = (left: SessionKey, right: SessionKey): boolean =>
  left.personaId === right.personaId && left.touchpointId === right.touchpointId;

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
    && sameSession(candidate.session, returnMove.session)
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

function checkLabel(returnMove: ResolvedPathMove, invoking: ResolvedPathMove, model: ModelView): string {
  const returnName = model.transitions.get(returnMove.edge)?.label ?? returnMove.edge;
  const invokeName = model.entryTransitions.get(invoking.edge)?.label ?? invoking.edge;
  return `Focus returns after ${returnName} to ${invokeName}`;
}

/** Pure check provider declaring a focus-restore check after every invocation return in a resolved UJG path. */
export const focusRestoreCheckProvider: CheckProvider = Object.freeze({
  checks(path: ResolvedPathView, model: ModelView): readonly ProposedCheck[] {
    const matched = new Set<MoveRef>();
    const proposed: ProposedCheck[] = [];
    for (let index = 0; index < path.moves.length; index++) {
      const move = path.moves[index]!;
      if (!move.invocationReturn) continue;
      const invoking = findInvokingMove(path.moves, index, matched, model);
      matched.add(invoking.ref);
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
