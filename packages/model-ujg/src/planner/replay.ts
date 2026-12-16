// The offline driver. Resolver proposals and the built-in selector both feed the step verifier, one step at a time, and
// end in the same finalizer. A selector reads a copy of the verifier's state and keeps none of its own, so nothing is
// applied or tracked twice. Where the selector's path needs concrete information, the driver yields the frontier and,
// if it is answered, goes on from there with the answer as input to that one relationship.
import { isRecord, unsupported } from "../errors.js";
import { establishArrival } from "../graph/arrivals.js";
import type { UjgModel } from "../model/model.js";
import { combinedInput, type RepresentationInput } from "../representation.js";
import type { ScenarioAuthority, ScenarioProjection } from "./authority.js";
import { endProposal, resultOf, type Replay } from "./finalize.js";
import { describeFrontier, sameAddress } from "./frontier.js";
import { asKernelView, createKernel, type SemanticKernel } from "./kernel.js";
import { beginRealization, reject, type Realization, type ScenarioProgress } from "./realization.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type PathProposal, type Resolver } from "./resolver.js";
import type { Selection, Selector, SemanticView } from "./selector.js";
import { heldTargets } from "./targets.js";
import { assertScenarioProposalShape, recordWitnesses } from "./verify-scenario.js";
import { verifyStep } from "./verify.js";

export type { ReplayedMove } from "./checks.js";
export type { Replay } from "./finalize.js";
export type { ReplayedInstruction } from "./realization.js";

/** The most proposals plus proposed steps one realization accepts. It bounds the work returned, not the time to return it. */
export const replayLimit = 4096;

/** A frontier the drive has reached, with the path as far as it goes and how many records of history come before it. */
export type Reached = Readonly<{ frontier: ConcreteFrontier; replay: Replay; at: number }>;

/** Verifies the whole proposals of a batch resolver, or of anyone else who states a path. */
export function replay(
  model: UjgModel,
  resolver: Pick<Resolver, "name" | "policies">,
  proposals: readonly PathProposal[],
  kernel: SemanticKernel = createKernel(model),
  scenario?: ScenarioAuthority,
  completion: CompletionMode = "reject-active-invocations"
): Replay {
  if (!Array.isArray(proposals) || !proposals.every((item) => isRecord(item) && Array.isArray(item.steps))) unsupported(`Resolver ${resolver.name}: proposals must be a list of proposals with steps`);
  const steps = proposals.reduce((total, proposal) => total + proposal.steps.length, 0);
  if (proposals.length + steps > replayLimit) unsupported(`Resolver ${resolver.name}: ${proposals.length} proposals with ${steps} steps exceed the replay limit of ${replayLimit}`);
  const run = beginRealization(model, resolver, kernel, scenario, completion);
  if (scenario) assertScenarioProposalShape(run, proposals);
  for (const [index, proposal] of proposals.entries()) {
    const owed = replayProposal(run, proposal, index, index === proposals.length - 1);
    if (owed) return resultOf(run, proposals, owed);
  }
  return resultOf(run, proposals);
}

/** One proposal: its steps as far as none is owed something, then its end. What is owed stops the whole resolution. */
function replayProposal(run: Realization, proposal: PathProposal, index: number, last: boolean): ConcreteFrontier | undefined {
  run.trace.proposalIndex = index;
  run.trace.proposal = proposal.name;
  for (const step of proposal.steps) {
    const owed = verifyStep(run, step);
    if (owed) return stoppedShort(run, proposal, owed);
  }
  if (proposal.frontier && !last) reject(run, "a frontier ends the resolution, but another proposal follows it");
  const owed = endProposal(run, proposal.frontier);
  return proposal.frontier ? undefined : owed;
}

/** A proposal that runs into an owed observation ends there. What it claims to lack has to be what is owed. */
function stoppedShort(run: Realization, { frontier: claimed }: PathProposal, owed: ConcreteFrontier): ConcreteFrontier {
  if (claimed && !sameAddress(claimed, owed)) reject(run, `ends at a ${claimed.kind} frontier of ${describeFrontier(claimed)}, but the ${owed.kind} information of ${describeFrontier(owed)} is owed first`);
  endProposal(run, claimed ?? owed);
  return claimed ?? owed;
}

function projectionOf({ authority, nextStepIndex, sessions }: ScenarioProgress): ScenarioProjection {
  const views = [...sessions].map(([id, { step, subjectOccurrence, context, experienced }]) =>
    [id, Object.freeze({ step, subjectOccurrence, context, experienced: new Set(experienced) })] as const);
  return Object.freeze({ steps: authority.steps, nextStepIndex, sessions: new Map(views) });
}

/** A copy of what the verifier holds: a selector reads it and can write nothing back. */
function viewOf({ kernel, sessions, scenario }: Realization): SemanticView {
  return {
    sessions: new Map([...sessions].map(([id, { key, configuration, qualified }]) => [id, { key, configuration, qualified: new Set(qualified) }])),
    kernel: asKernelView(kernel),
    ...(scenario ? { scenario: projectionOf(scenario) } : {})
  };
}

/**
 * One relationship of a selection: the selector chooses it, the verifier applies it, and only then is the proposed
 * context adopted. A step that waits for an owed observation ends the selection there, and keeps the context it was asked with.
 */
export function selectStep<C>(run: Realization, selector: Selector<C>, context: C): Selection<C> {
  const selected = selector.select(viewOf(run), context);
  if ("end" in selected) return { context, end: selected.end };
  const owed = verifyStep(run, selected.step);
  return owed ? { context, end: { frontier: owed } } : { step: selected.step, context: selected.context };
}

/**
 * The information of the relationship being resolved: everything read for it, on top of what the caller supplied, and
 * nothing read for an earlier one. An accepted movement or opening ends the relationship.
 */
function relationshipOf(run: Realization) {
  const { structure, recognition } = run.kernel.representation;
  const supplied: RepresentationInput = { structure, recognition };
  const asked = new Set<string>();
  let input = supplied, current = run;
  return {
    get run() { return current; },
    consume(): void {
      input = supplied;
      current = run;
      asked.clear();
    },
    /** `answer` becomes part of the input; the member of an arrival is established on its stay. */
    acquire(frontier: ConcreteFrontier, answer: RepresentationInput): void {
      const address = JSON.stringify({ ...frontier, locators: undefined });
      if (asked.has(address)) unsupported(`${describeFrontier(frontier)} is asked for again: what was read there does not let the resolution go on`);
      asked.add(address);
      input = combinedInput(input, answer);
      current = { ...run, kernel: createKernel(run.model, input) };
      const [disagreement] = current.kernel.representation.disagreements;
      if (disagreement) unsupported(`What was recognized at ${describeFrontier(frontier)} disagrees with what was expected: ${disagreement}`);
      if (frontier.kind === "arrival") identify(current, frontier, answer);
    }
  };
}

function identify(run: Realization, frontier: Extract<ConcreteFrontier, { kind: "arrival" }>, answer: RepresentationInput): void {
  const id = sessionId(frontier.session);
  const session = run.sessions.get(id)!;
  session.configuration = establishArrival(session.configuration, frontier, answer.structure!.arrivals![0]!.members[0]!);
  session.targets = heldTargets(session.targets, run.kernel.representation.recognition, session.configuration);
  recordWitnesses(run, id);
}

/** Whether a step ends the relationship whose information it used. */
const concludes = (step: object): boolean => "open" in step || "move" in step;

/**
 * Drives `selector` to its end through `selectStep`, as the single proposal `proposal`. It yields each frontier it
 * reaches: given what was read there, it goes on; given nothing, it ends there.
 */
export function* driving<C>(run: Realization, proposal: string, selector: Selector<C>, maxSteps = replayLimit): Generator<Reached, Replay, RepresentationInput | undefined> {
  run.trace.proposal = proposal;
  const relationship = relationshipOf(run);
  let context = selector.initialContext();
  for (let steps = 1; ;) {
    const next = selectStep(relationship.run, selector, context);
    if (!("end" in next)) {
      if (steps++ > maxSteps) unsupported(`Selector ${selector.name}: exceeds ${maxSteps} steps without completing`);
      context = next.context;
      if (concludes(next.step)) relationship.consume();
      continue;
    }
    const frontier = endProposal(relationship.run, next.end.frontier);
    const result = resultOf(relationship.run, [{ name: proposal, ...next.end, ...(frontier ? { frontier } : {}) }]);
    if (!frontier) return result;
    const answer = yield { frontier, replay: result, at: run.trace.history.length };
    if (!answer) return result;
    relationship.acquire(frontier, answer);
  }
}

/** `driving` with nothing to read from: it ends at the first frontier. */
export function drive<C>(run: Realization, proposal: string, selector: Selector<C>, maxSteps = replayLimit): Replay {
  const steps = driving(run, proposal, selector, maxSteps);
  let next = steps.next();
  while (!next.done) next = steps.next(undefined);
  return next.value;
}
