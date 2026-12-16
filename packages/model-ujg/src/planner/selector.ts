// Step-level Selector execution (separating proposed and accepted cursors) and the batch-to-step adapter for
// coverage-extension Resolvers such as `@journey-mesh/focus`. The `driveSelector` and `collectProposal` helpers
// bridge into `replay()` for Checkpoint 1 and will be removed in Checkpoint 2 when replay becomes step-local.
import { unsupported } from "../errors.js";
import { candidateKey } from "../graph/candidates.js";
import { compositeOccurrences, type Configuration } from "../graph/configuration.js";
import { observableLeaves } from "../graph/invocation.js";
import type { KernelView } from "./kernel.js";
import {
  sessionId, type ConcreteFrontier, type ModelView, type PathProposal, type PlannedEvidence, type ProposedStep,
  type Selector, type SelectorDecision, type SemanticSessionView, type SemanticView, type SessionKey, type StayRef
} from "./resolver.js";

/** Result of evaluating one `Selector.select()` decision. `acceptedContext` advances strictly on `accepted`. */
export type SelectorOutcome<C = unknown> =
  | Readonly<{ kind: "accepted"; step: ProposedStep; view: SemanticView; acceptedContext: C; proposedContext: C }>
  | Readonly<{ kind: "rejected"; reason: string; decision: SelectorDecision; acceptedContext: C; proposedContext: C }>
  | Readonly<{ kind: "needs"; frontier: ConcreteFrontier; evidence?: PlannedEvidence; acceptedContext: C; proposedContext: C }>
  | Readonly<{ kind: "complete"; evidence?: PlannedEvidence; acceptedContext: C; proposedContext: C }>;

/** Result of driving a `Selector` until `complete` or `needs`. */
export type DrivenSelection<C = unknown> = Readonly<{
  proposal: PathProposal;
  acceptedContext: C;
}>;

/** Build a frozen read-only `SemanticSessionView` for one session configuration. */
export function semanticSessionOf(key: SessionKey, kernel: KernelView, configuration: Configuration): SemanticSessionView {
  const blocker = kernel.completionBlocker(configuration);
  return Object.freeze({
    key, configuration, candidates: kernel.candidates(configuration), permitted: kernel.permittedMoves(configuration),
    ...(blocker ? { blocker } : {})
  });
}

/** Build a frozen read-only `SemanticView` across `sessions` over `kernel`. */
export const semanticViewOf = (sessions: ReadonlyMap<string, SemanticSessionView>, kernel: KernelView): SemanticView =>
  Object.freeze({ sessions: new Map(sessions), kernel });

/** Convert a non-terminal `SelectorDecision` into a `ProposedStep`. */
export function decisionToStep(decision: Exclude<SelectorDecision, { kind: "needs" | "complete" }>): ProposedStep {
  const provenance = decision.provenance ? { provenance: decision.provenance } : {};
  if (decision.kind === "enter") return "open" in decision ? { open: decision.open, ...provenance } : { arrive: decision.arrive, ...provenance };
  if (decision.kind === "observe") return { observe: decision.stay, ...provenance };
  return { move: decision.candidate, session: decision.session, ...provenance };
}

function requiredBlockerIn(sessions: ReadonlyMap<string, SemanticSessionView>, exceptKey?: string): string | undefined {
  for (const [id, session] of sessions) {
    if (id !== exceptKey && session.blocker?.kind === "required") return `${session.blocker.description} in ${id}`;
  }
  return undefined;
}

type Transition = Readonly<{ ok: true; view: SemanticView }> | Readonly<{ ok: false; reason: string }>;
const ok = (view: SemanticView): Transition => ({ ok: true, view });
const fail = (reason: string): Transition => ({ ok: false, reason });

function withSession(view: SemanticView, key: SessionKey, configuration: Configuration): SemanticView {
  const next = new Map(view.sessions);
  next.set(sessionId(key), semanticSessionOf(key, view.kernel, configuration));
  return semanticViewOf(next, view.kernel);
}

function applyEnter(model: ModelView, view: SemanticView, decision: Extract<SelectorDecision, { kind: "enter" }>): Transition {
  const pending = requiredBlockerIn(view.sessions);
  if (pending) return fail(`Cannot enter before ${pending}`);
  if ("open" in decision) {
    const { entry, session } = decision.open;
    if (!model.graph.entries.has(entry) && model.graph.vertices.get(entry)?.kind !== "composite") {
      return fail(`${entry} is neither a JourneyEntry nor a CompositeState`);
    }
    return ok(withSession(view, session, view.kernel.open(decision.open)));
  }
  const key = sessionId(decision.arrive.session);
  const session = view.sessions.get(key);
  if (!session) return fail(`Arrives at ${decision.arrive.subject} in ${key}, which was never opened`);
  if (!compositeOccurrences(session.configuration, decision.arrive.subject).length) {
    return fail(`Arrives at ${decision.arrive.subject}, which is not current in ${key}`);
  }
  return ok(view);
}

function applyMove(view: SemanticView, decision: Extract<SelectorDecision, { kind: "move" }>): Transition {
  const key = sessionId(decision.session);
  const session = view.sessions.get(key);
  if (!session) return fail(`Moves in ${key}, which was never opened`);
  const otherRequired = requiredBlockerIn(view.sessions, key);
  if (otherRequired) return fail(`Moves ${decision.candidate.edge} while ${otherRequired} is not taken`);
  const wanted = decision.candidate.from?.scope && candidateKey(decision.candidate);
  const matched = session.permitted.find((item) => candidateKey(item) === wanted);
  if (!matched) return fail(`${decision.candidate.edge} at ${decision.candidate.source} is not a current permitted candidate in ${key}`);
  if (!matched.resolvable) return fail(`${matched.edge} at ${matched.source} is not resolvable: ${matched.reason ?? "unresolved movement"}`);
  return ok(withSession(view, decision.session, view.kernel.apply(session.configuration, matched)));
}

function applyObserve(view: SemanticView, stay: StayRef): Transition {
  const key = sessionId(stay.session);
  const session = view.sessions.get(key);
  if (!session) return fail(`Observes ${stay.vertex} in ${key}, which was never opened`);
  const pending = requiredBlockerIn(view.sessions);
  if (pending) return fail(`Observes ${stay.vertex} before ${pending}`);
  const leaf = observableLeaves(session.configuration).find((item) => item.id === stay.occurrence);
  if (!leaf || leaf.vertex !== stay.vertex || leaf.vertexOccurrence !== stay.vertexOccurrence) {
    return fail(`${stay.vertex} at ${stay.occurrence} (${stay.vertexOccurrence}) is not an active observable State in ${key}`);
  }
  return ok(view);
}

/**
 * Ask `selector` for one step from `acceptedContext`. Missing evidence (`needs`) and rejected decisions leave
 * `acceptedContext` unchanged, keeping proposed and accepted cursors strictly distinct.
 */
export function stepSelector<C>(model: ModelView, view: SemanticView, selector: Selector<C>, acceptedContext: C): SelectorOutcome<C> {
  const { context: proposedContext, decision } = selector.select(model, view, acceptedContext);
  if (decision.kind === "needs") {
    return Object.freeze({ kind: "needs", frontier: decision.frontier, ...(decision.evidence ? { evidence: decision.evidence } : {}), acceptedContext, proposedContext });
  }
  if (decision.kind === "complete") {
    return Object.freeze({ kind: "complete", ...(decision.evidence ? { evidence: decision.evidence } : {}), acceptedContext, proposedContext });
  }
  const applied = decision.kind === "enter" ? applyEnter(model, view, decision) : decision.kind === "move" ? applyMove(view, decision) : applyObserve(view, decision.stay);
  if (!applied.ok) return Object.freeze({ kind: "rejected", reason: applied.reason, decision, acceptedContext, proposedContext });
  return Object.freeze({ kind: "accepted", step: decisionToStep(decision), view: applied.view, acceptedContext: proposedContext, proposedContext });
}

/**
 * Temporary Checkpoint 1 bridge: drives a `Selector` through `stepSelector` until `complete` or `needs` and emits one
 * `PathProposal` for `replay()`. Replaced in Checkpoint 2 by the step-local verifier/emitter.
 */
export function driveSelector<C>(model: ModelView, kernel: KernelView, name: string, selector: Selector<C>, maxSteps: number): DrivenSelection<C> {
  let view = semanticViewOf(new Map(), kernel);
  let acceptedContext = selector.initialContext();
  const steps: ProposedStep[] = [];
  for (;;) {
    const outcome = stepSelector(model, view, selector, acceptedContext);
    acceptedContext = outcome.acceptedContext;
    if (outcome.kind === "rejected") unsupported(`Selector ${selector.name}: ${outcome.reason}`);
    if (outcome.kind === "needs") {
      return Object.freeze({ proposal: Object.freeze({ name, steps: Object.freeze(steps), frontier: outcome.frontier, ...(outcome.evidence ? { evidence: outcome.evidence } : {}) }), acceptedContext });
    }
    if (outcome.kind === "complete") {
      return Object.freeze({ proposal: Object.freeze({ name, steps: Object.freeze(steps), ...(outcome.evidence ? { evidence: outcome.evidence } : {}) }), acceptedContext });
    }
    if (steps.length >= maxSteps) unsupported(`Selector ${selector.name}: exceeds ${maxSteps} steps without completing; specify resolver.options.select for bounded selection`);
    steps.push(outcome.step);
    view = outcome.view;
  }
}

/** Thin batch-to-step adapter: exposes one `PathProposal` (e.g. from `focus/invocations`) as a step-level `Selector`. */
export function proposalSelector(proposal: PathProposal): Selector<number> {
  return Object.freeze({
    name: proposal.name,
    initialContext: () => 0,
    select(_model: ModelView, _view: SemanticView, stepIndex: number) {
      const step = proposal.steps[stepIndex];
      const evidence = proposal.evidence ? { evidence: proposal.evidence } : {};
      if (!step) {
        return Object.freeze({ context: stepIndex, decision: Object.freeze(proposal.frontier ? { kind: "needs", frontier: proposal.frontier, ...evidence } : { kind: "complete", ...evidence }) });
      }
      const provenance = step.provenance ? { provenance: step.provenance } : {};
      const decision: SelectorDecision = "open" in step ? { kind: "enter", open: step.open, ...provenance }
        : "arrive" in step ? { kind: "enter", arrive: step.arrive, ...provenance }
        : "observe" in step ? { kind: "observe", stay: step.observe, ...provenance }
        : { kind: "move", session: step.session, candidate: step.move, ...provenance };
      return Object.freeze({ context: stepIndex + 1, decision: Object.freeze(decision) });
    }
  });
}

/**
 * Temporary Checkpoint 1 bridge: yields a batch `PathProposal`'s steps through `proposalSelector` without altering
 * `replay()`'s authoritative diagnostics on malformed or tampered extension proposals. Removed in Checkpoint 2.
 */
export function collectProposal(model: ModelView, view: SemanticView, proposal: PathProposal): PathProposal {
  const selector = proposalSelector(proposal);
  let context = selector.initialContext();
  const steps: ProposedStep[] = [];
  for (;;) {
    const next = selector.select(model, view, context);
    if (next.decision.kind === "needs") {
      return Object.freeze({ name: proposal.name, steps: Object.freeze(steps), frontier: next.decision.frontier, ...(next.decision.evidence ? { evidence: next.decision.evidence } : {}) });
    }
    if (next.decision.kind === "complete") {
      return Object.freeze({ name: proposal.name, steps: Object.freeze(steps), ...(next.decision.evidence ? { evidence: next.decision.evidence } : {}) });
    }
    context = next.context;
    steps.push(decisionToStep(next.decision));
  }
}
