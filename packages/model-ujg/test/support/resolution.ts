// The Scenario resolver and replay over a representation: what resolving once more makes of what was supplied.
import { unsupported } from "../../src/errors.js";
import { candidateKey } from "../../src/graph/candidates.js";
import type { Configuration, OccurrenceId } from "../../src/graph/configuration.js";
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority, type ScenarioAuthority } from "../../src/planner/authority.js";
import { asKernelView, createKernel, type Candidate, type SemanticKernel } from "../../src/planner/kernel.js";
import type { MemberRequirement } from "../../src/planner/members.js";
import { beginRealization } from "../../src/planner/realization.js";
import { replay, replayLimit, selectStep, semanticSessionOf, semanticViewOf } from "../../src/planner/replay.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type PathProposal, type ProposedStep, type SessionKey } from "../../src/planner/resolver.js";
import { scenarioMemberOptions, scenarioOptions, type SelectionItem } from "../../src/planner/resolvers/scenario/options.js";
import { defaultMaxMoves, scenarioSelector, type Endpoint, type ScenarioCursor } from "../../src/planner/resolvers/scenario/resolve.js";
import type { RepresentationInput } from "../../src/representation.js";

const testSession: SessionKey = { personaId: "urn:test:persona", touchpointId: "urn:test:touchpoint" };

export const scenarioResolver = { name: "scenario" } as const;

/** The built-in Scenario selection over `kernel`, as the one proposal of the steps it chose, for replay to verify again. */
export function scenarioProposals(model: UjgModel, kernel: SemanticKernel, authority: ScenarioAuthority, options?: Readonly<Record<string, unknown>>): PathProposal[] {
  const parsed = scenarioOptions(model, options);
  const selector = scenarioSelector(model, parsed, authority);
  const run = beginRealization(model, scenarioResolver, kernel, authority, parsed.completion);
  run.trace.proposal = authority.scenario;
  const limit = parsed.select === undefined ? defaultMaxMoves : replayLimit;
  const steps: ProposedStep[] = [];
  for (let context = selector.initialContext(); ;) {
    const next = selectStep(run, selector, context);
    if ("end" in next) return [{ name: authority.scenario, steps, ...next.end }];
    if (steps.length >= limit) unsupported(`Selector scenario: exceeds ${limit} steps without completing`);
    steps.push(next.step);
    context = next.context;
  }
}

export function scenarioResolution(model: UjgModel, representation: RepresentationInput, options?: Readonly<Record<string, unknown>>) {
  const kernel = createKernel(model, representation);
  const authority = scenarioAuthority(model, undefined, undefined, scenarioMemberOptions(model, options));
  const parsed = scenarioOptions(model, options);
  const proposals = scenarioProposals(model, kernel, authority, options);
  return { kernel, authority, resolver: scenarioResolver, proposals, result: replay(model, scenarioResolver, proposals, kernel, authority, parsed.completion) };
}

export type WalkedMove = Readonly<{ candidate: Candidate; before: Configuration; required: boolean }>;
export type WalkedSubject = Readonly<{ moves: readonly WalkedMove[]; configuration: Configuration; endpoint: Endpoint; frontier?: ConcreteFrontier }>;
export type WalkSubjectOptions = Readonly<{
  select?: readonly SelectionItem[];
  members?: readonly MemberRequirement[];
  completion?: CompletionMode;
  kernel?: SemanticKernel;
  maxMoves?: number;
}>;

/** Drives `scenarioSelector` across a single already-opened `subject` occurrence without `walk()` or legacy policies. */
export function walkSubject(model: UjgModel, start: Configuration, subject: OccurrenceId, options: WalkSubjectOptions = {}): WalkedSubject {
  const kernel = options.kernel ?? createKernel(model);
  const view = asKernelView(kernel);
  const composite = start.composites.get(subject);
  const journey = start.journeys.get(subject);
  const subjectId = composite?.composite ?? journey?.journey ?? subject;
  const authority: ScenarioAuthority = {
    scenario: "urn:test:scenario",
    steps: [{ step: "urn:test:step", scenario: "urn:test:scenario", scenarioPath: ["urn:test:step"], subject: subjectId, effectiveConditions: [] }],
    assumptions: { conditions: {}, steps: {} },
    members: options.members ?? []
  };
  const parsed = { members: options.members ?? [], completion: options.completion ?? "reject-active-invocations", ...(options.select !== undefined ? { select: options.select } : {}) };
  const selector = scenarioSelector(model, parsed, authority);
  let cursor: ScenarioCursor = {
    stepIndex: 0, active: { session: testSession, subject }, experienced: { [sessionId(testSession)]: [subject] },
    selectionIndex: 0, pendingMemberMoves: [], endpoints: []
  };
  let configuration = start;
  const moves: WalkedMove[] = [];
  const limit = options.maxMoves ?? (options.select === undefined ? defaultMaxMoves : 4096);
  for (;;) {
    const sessions = new Map([[sessionId(testSession), semanticSessionOf(testSession, view, configuration)]]);
    const { context, decision } = selector.select(model, semanticViewOf(sessions, view), cursor);
    if (decision.kind === "complete") {
      const endpoint: Endpoint = (decision.evidence?.endpoints?.[0]?.endsWith(": exit")) ? "exit" : "completed";
      return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint });
    }
    if (decision.kind === "needs") return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint: "frontier", frontier: decision.frontier });
    cursor = context;
    if (decision.kind !== "move") continue;
    if (moves.length >= limit) unsupported(`Selector scenario: exceeds ${limit} steps without completing`);
    const key = candidateKey(decision.candidate);
    const candidate = view.permittedMoves(configuration).find((item) => candidateKey(item) === key) ?? unsupported(`${decision.candidate.edge} is not a current permitted candidate`);
    moves.push({ candidate, before: configuration, required: candidate.required });
    configuration = view.apply(configuration, candidate);
  }
}
