// The Scenario resolver and replay over a representation: what resolving once more makes of what was supplied.
import { unsupported } from "../../src/errors.js";
import { candidateKey } from "../../src/graph/candidates.js";
import type { Configuration, OccurrenceId } from "../../src/graph/configuration.js";
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority, type ScenarioAuthority } from "../../src/planner/authority.js";
import { asKernelView, createKernel, type Candidate, type SemanticKernel } from "../../src/planner/kernel.js";
import type { MemberRequirement } from "../../src/planner/members.js";
import { replay } from "../../src/planner/replay.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type SessionKey } from "../../src/planner/resolver.js";
import { scenarioMemberOptions, scenarioOptions, type SelectionItem } from "../../src/planner/resolvers/scenario/options.js";
import { defaultMaxMoves, scenarioResolver, scenarioSelector, type Endpoint, type ScenarioCursor } from "../../src/planner/resolvers/scenario/resolve.js";
import { semanticSessionOf, semanticViewOf, stepSelector } from "../../src/planner/selector.js";
import type { RepresentationInput } from "../../src/representation.js";

const testSession: SessionKey = { personaId: "urn:test:persona", touchpointId: "urn:test:touchpoint" };

export function scenarioResolution(model: UjgModel, representation: RepresentationInput, options?: Readonly<Record<string, unknown>>) {
  const kernel = createKernel(model, representation);
  const authority = scenarioAuthority(model, undefined, undefined, scenarioMemberOptions(model, options));
  const resolver = scenarioResolver(authority);
  const parsed = scenarioOptions(model, options);
  const proposals = resolver.resolve({ model, kernel: asKernelView(kernel), ...(options ? { options } : {}) });
  return { kernel, authority, resolver, proposals, result: replay(model, resolver, proposals, kernel, authority, parsed.completion) };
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
    const outcome = stepSelector(model, semanticViewOf(sessions, view), selector, cursor);
    if (outcome.kind === "complete") {
      const endpoint: Endpoint = (outcome.evidence?.endpoints?.[0]?.endsWith(": exit")) ? "exit" : "completed";
      return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint });
    }
    if (outcome.kind === "needs") return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint: "frontier", frontier: outcome.frontier });
    if (outcome.kind === "rejected") unsupported(outcome.reason);
    cursor = outcome.acceptedContext;
    if (!("move" in outcome.step)) continue;
    if (moves.length >= limit) unsupported(`Selector scenario: exceeds ${limit} steps without completing`);
    const key = candidateKey(outcome.step.move);
    const candidate = view.permittedMoves(configuration).find((item) => candidateKey(item) === key)!;
    moves.push({ candidate, before: configuration, required: candidate.required });
    configuration = view.apply(configuration, candidate);
  }
}
