// The Scenario resolver and replay over a representation: what resolving once more makes of what was supplied.
import { unsupported } from "../../src/errors.js";
import { candidateKey } from "../../src/graph/candidates.js";
import type { Configuration, OccurrenceId } from "../../src/graph/configuration.js";
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority, subjectAfter, type ScenarioAuthority } from "../../src/planner/authority.js";
import { conditionContextFor } from "../../src/planner/conditions.js";
import { asKernelView, createKernel, type Candidate, type SemanticKernel } from "../../src/planner/kernel.js";
import type { MemberRequirement } from "../../src/planner/members.js";
import { assertNoActiveInvocations, assertNoRequiredPending, beginRealization } from "../../src/planner/realization.js";
import { replay, replayLimit, selectStep } from "../../src/planner/replay.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type PathProposal, type ProposedStep, type SessionKey } from "../../src/planner/resolver.js";
import { scenarioOptions, type SelectionItem } from "../../src/planner/resolvers/scenario/options.js";
import { defaultMaxMoves, scenarioSelector, type Endpoint } from "../../src/planner/resolvers/scenario/resolve.js";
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
  const parsed = scenarioOptions(model, options);
  const authority = scenarioAuthority(model, undefined, undefined, parsed.members);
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

/** What the verifier requires at the end of an experience of a session that stands at `configuration`. */
function assertEndsAt(model: UjgModel, kernel: SemanticKernel, scenario: string, configuration: Configuration, completion: CompletionMode) {
  const run = beginRealization(model, scenarioResolver, kernel);
  run.trace.proposal = scenario;
  run.sessions.set(sessionId(testSession), { key: testSession, configuration, targets: new Map(), qualified: new Set() });
  assertNoRequiredPending(run, "ends");
  if (completion === "reject-active-invocations") assertNoActiveInvocations(run, "ends");
}

/**
 * The built-in selector alone over one Step whose subject is the already current `subject` occurrence of `start`, so
 * that structural paths this binding cannot execute are walked too. The Step's progress stands in for the verifier's,
 * and a completed walk has to satisfy what the verifier requires at the end.
 */
export function walkSubject(model: UjgModel, start: Configuration, subject: OccurrenceId, options: WalkSubjectOptions = {}): WalkedSubject {
  const kernel = options.kernel ?? createKernel(model);
  const view = asKernelView(kernel);
  const subjectId = start.composites.get(subject)?.composite ?? start.journeys.get(subject)?.journey ?? subject;
  const step = { step: "urn:test:step", scenario: "urn:test:scenario", scenarioPath: ["urn:test:step"], subject: subjectId, effectiveConditions: [] };
  const members = options.members ?? [];
  const authority: ScenarioAuthority = { scenario: "urn:test:scenario", steps: [step], assumptions: { conditions: {}, steps: {} }, members };
  const parsed = { members, completion: options.completion ?? "reject-active-invocations", ...(options.select !== undefined ? { select: options.select } : {}) };
  const selector = scenarioSelector(model, parsed, authority);
  const id = sessionId(testSession);
  const context = conditionContextFor(step, authority.assumptions);
  const experienced = new Set([subject]);
  let occurrence = subject;
  let cursor = selector.initialContext();
  let configuration = start;
  const moves: WalkedMove[] = [];
  const limit = options.maxMoves ?? (options.select === undefined ? defaultMaxMoves : 4096);
  for (;;) {
    const next = selector.select({
      sessions: new Map([[id, { key: testSession, configuration }]]), kernel: view,
      scenario: { steps: authority.steps, nextStepIndex: 1, sessions: new Map([[id, { step, subjectOccurrence: occurrence, context, experienced }]]) }
    }, cursor);
    if ("end" in next) {
      const { frontier, evidence } = next.end;
      if (frontier) return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint: "frontier", frontier });
      assertEndsAt(model, kernel, authority.scenario, configuration, parsed.completion);
      const endpoint: Endpoint = evidence?.endpoints?.[0]?.endsWith(": exit") ? "exit" : "completed";
      return Object.freeze({ moves: Object.freeze(moves), configuration, endpoint });
    }
    cursor = next.context;
    if (!("move" in next.step)) continue;
    if (moves.length >= limit) unsupported(`Selector scenario: exceeds ${limit} steps without completing`);
    const { edge } = next.step.move;
    const key = candidateKey(next.step.move);
    const candidate = view.permittedMoves(configuration).find((item) => candidateKey(item) === key) ?? unsupported(`${edge} is not a current permitted candidate`);
    moves.push({ candidate, before: configuration, required: candidate.required });
    configuration = view.apply(configuration, candidate);
    occurrence = subjectAfter(configuration, candidate, occurrence);
    experienced.add(occurrence);
  }
}
