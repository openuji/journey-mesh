// The offline driver. Resolver proposals and the built-in selector both feed the step verifier, one step at a time, and
// end in the same finalizer. A selector reads a copy of the verifier's state and keeps none of its own, so nothing is
// applied or tracked twice.
import { isRecord, unsupported } from "../errors.js";
import type { UjgModel } from "../model/model.js";
import type { ScenarioAuthority, ScenarioProjection } from "./authority.js";
import { endProposal, resultOf, type Replay } from "./finalize.js";
import { asKernelView, createKernel, type SemanticKernel } from "./kernel.js";
import { beginRealization, reject, type Realization, type ScenarioProgress } from "./realization.js";
import type { CompletionMode, PathProposal, Resolver } from "./resolver.js";
import type { Selection, Selector, SemanticView } from "./selector.js";
import { assertScenarioProposalShape } from "./verify-scenario.js";
import { verifyStep } from "./verify.js";

export type { ReplayedMove } from "./checks.js";
export type { Replay } from "./finalize.js";
export type { ReplayedInstruction } from "./realization.js";

/** The most proposals plus proposed steps one realization accepts. It bounds the work returned, not the time to return it. */
export const replayLimit = 4096;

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
    run.trace.proposalIndex = index;
    run.trace.proposal = proposal.name;
    for (const step of proposal.steps) if (!run.trace.frontier) verifyStep(run, step);
    if (proposal.frontier && index < proposals.length - 1) reject(run, "a frontier ends the resolution, but another proposal follows it");
    endProposal(run, proposal.frontier);
    if (run.trace.frontier) break;
  }
  return resultOf(run, proposals);
}

function projectionOf({ authority, nextStepIndex, sessions }: ScenarioProgress): ScenarioProjection {
  const views = [...sessions].map(([id, { step, subjectOccurrence, context, experienced }]) =>
    [id, Object.freeze({ step, subjectOccurrence, context, experienced: new Set(experienced) })] as const);
  return Object.freeze({ steps: authority.steps, nextStepIndex, sessions: new Map(views) });
}

/** A copy of what the verifier holds: a selector reads it and can write nothing back. */
function viewOf({ kernel, sessions, scenario }: Realization): SemanticView {
  return {
    sessions: new Map([...sessions].map(([id, { key, configuration }]) => [id, { key, configuration }])),
    kernel: asKernelView(kernel),
    ...(scenario ? { scenario: projectionOf(scenario) } : {})
  };
}

/**
 * One relationship of a selection: the selector chooses it, the verifier applies it, and only then is the proposed
 * context adopted. A selection that ends keeps the context it was asked with.
 */
export function selectStep<C>(run: Realization, selector: Selector<C>, context: C): Selection<C> {
  const selected = selector.select(viewOf(run), context);
  if ("end" in selected) return { context, end: selected.end };
  return { step: verifyStep(run, selected.step), context: selected.context };
}

/** Drives `selector` to its end through `selectStep`, as the single proposal `proposal`. */
export function drive<C>(run: Realization, proposal: string, selector: Selector<C>, maxSteps = replayLimit): Replay {
  run.trace.proposal = proposal;
  let context = selector.initialContext();
  for (let steps = 1; ; steps++) {
    const next = selectStep(run, selector, context);
    if ("end" in next) {
      endProposal(run, next.end.frontier);
      return resultOf(run, [{ name: proposal, ...next.end }]);
    }
    if (steps > maxSteps) unsupported(`Selector ${selector.name}: exceeds ${maxSteps} steps without completing`);
    if (run.trace.frontier) return resultOf(run, [{ name: proposal }]);
    context = next.context;
  }
}
