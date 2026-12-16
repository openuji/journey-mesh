// The offline driver. Batch proposals and step-level selectors both feed the step verifier, one step at a time, and end
// in the same finalizer. A selector sees only a view derived from the verifier's own state, so nothing is applied twice.
import { isRecord, unsupported } from "../errors.js";
import type { Configuration } from "../graph/configuration.js";
import type { UjgModel } from "../model/model.js";
import type { ScenarioAuthority } from "./authority.js";
import { endProposal, resultOf, type Replay } from "./finalize.js";
import { asKernelView, createKernel, type KernelView, type SemanticKernel } from "./kernel.js";
import { beginRealization, reject, type Realization } from "./realization.js";
import type {
  CompletionMode, PathProposal, ProposedStep, Resolver, Selector, SelectorDecision, SemanticSessionView, SemanticView, SessionKey
} from "./resolver.js";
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
    for (const step of proposal.steps) verifyStep(run, step);
    if (proposal.frontier && index < proposals.length - 1) reject(run, "a frontier ends the resolution, but another proposal follows it");
    endProposal(run, proposal.frontier);
  }
  return resultOf(run, proposals);
}

/** One session as a selector sees it, derived from its configuration. */
export function semanticSessionOf(key: SessionKey, kernel: KernelView, configuration: Configuration): SemanticSessionView {
  const blocker = kernel.completionBlocker(configuration);
  return Object.freeze({
    key, configuration, candidates: kernel.candidates(configuration), permitted: kernel.permittedMoves(configuration),
    ...(blocker ? { blocker } : {})
  });
}

export const semanticViewOf = (sessions: ReadonlyMap<string, SemanticSessionView>, kernel: KernelView): SemanticView =>
  Object.freeze({ sessions: new Map(sessions), kernel });

const viewOf = (run: Realization, kernel: KernelView) => semanticViewOf(
  new Map([...run.semantic.sessions].map(([id, { key, configuration }]) => [id, semanticSessionOf(key, kernel, configuration)])), kernel);

/** How a selection ends: at a frontier, or complete, with the evidence the selector planned. */
export type Ending = Pick<PathProposal, "frontier" | "evidence">;

type Choice = Readonly<{ step: unknown }> | Readonly<{ end: Ending }>;

const provenanceOf = ({ provenance }: Readonly<{ provenance?: unknown }>) => (provenance === undefined ? {} : { provenance });
const evidenceOf = ({ evidence }: Pick<PathProposal, "evidence">) => (evidence === undefined ? {} : { evidence });

/** What each kind of decision asks for: a step to verify, or the end of the selection. */
const choices: { [K in SelectorDecision["kind"]]: (decision: Extract<SelectorDecision, { kind: K }>) => Choice } = {
  enter: (decision) => ({ step: "open" in decision ? { open: decision.open, ...provenanceOf(decision) } : { arrive: decision.arrive, ...provenanceOf(decision) } }),
  move: (decision) => ({ step: { move: decision.candidate, session: decision.session, ...provenanceOf(decision) } }),
  observe: (decision) => ({ step: { observe: decision.stay, ...provenanceOf(decision) } }),
  needs: (decision) => ({ end: { frontier: decision.frontier, ...evidenceOf(decision) } }),
  complete: (decision) => ({ end: evidenceOf(decision) })
};

/** A selector's decision, read as untrusted input. */
function choiceOf(name: string, selected: unknown): Choice {
  const decision = isRecord(selected) ? selected.decision : undefined;
  if (!isRecord(decision)) return unsupported(`Selector ${name}: select() must return a context and a decision`);
  const { kind } = decision;
  if (typeof kind !== "string" || !Object.hasOwn(choices, kind)) unsupported(`Selector ${name}: unknown decision kind ${JSON.stringify(kind)}; expected one of ${Object.keys(choices).join(", ")}`);
  const choice = (choices[kind as SelectorDecision["kind"]] as (value: unknown) => Choice)(decision);
  if ("end" in choice && kind === "needs" && !isRecord(choice.end.frontier)) unsupported(`Selector ${name}: a needs decision names a frontier`);
  return choice;
}

/**
 * One relationship of a step-level selection: the selector chooses it, the verifier applies it, and only then is the
 * proposed context adopted. A selection that ends keeps the context it was asked with.
 */
export function selectStep<C>(run: Realization, selector: Selector<C>, context: C): Readonly<{ context: C; step: ProposedStep }> | Readonly<{ context: C; end: Ending }> {
  const selected = selector.select(run.model, viewOf(run, asKernelView(run.kernel)), context);
  const choice = choiceOf(selector.name, selected);
  if ("end" in choice) return { context, end: choice.end };
  return { step: verifyStep(run, choice.step), context: selected.context };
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
    context = next.context;
  }
}
