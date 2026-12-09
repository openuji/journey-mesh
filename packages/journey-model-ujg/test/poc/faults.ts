// Missing and unauthorized movement consequences, each written as a faulty extension in every implementation's own
// style: a careless rule for the kernel-style baseline (as in test/outgoing.test.ts), a construct producer with
// fabricated facts for the typed delta, and a faulty producer for the primitives. Each must be refused, and the
// question is where: before application, after it by the central D10 check, or not at all.
import type { ExecutableMoveRule, MoveRule } from "../../src/semantics/candidates.js";
import { transitionRule } from "../../src/semantics/rules/transition.js";
import { removeJourney } from "../../src/semantics/scope.js";
import { judge, occurrenceOf, references, type Situation } from "./acceptance.js";
import { kernel9aWith, primitivesWith, typedRulesAt9a, typedWith, type implementations } from "./implementations.js";
import { stage9aRules } from "./kernel9a/kernel.js";
import { outgoingRule } from "./kernel9a/outgoing.js";
import { producers, type Movement, type Producer } from "./primitives/movement.js";
import { invoked, withHome, type Models } from "./scenarios.js";
import type { Implementation, Verdict } from "./stage9a.js";
import type { Intent } from "./typed/front.js";

const signOut = (configuration = invoked) => ({ configuration, edge: "urn:out:sign-out", source: "o3" });

/** The faults and the movement each is tried on. */
export const faults = {
  /** Ends the invoked Settings through a foreign JourneyExit and keeps Account's suspended stay: the departure is missing. */
  omitsSourceDeparture: signOut(),
  /** Performs Sign out and also leaves the unrelated Home root o5. */
  leavesUnrelated: signOut(withHome),
  /** Retargets Sign out to Settings' own JourneyExit and claims completion. */
  claimsCompletion: signOut(),
  /** Has the local Transition to privacy cancel the invocation by departing to Account's signed-out entry. */
  ungroundedCancellation: { configuration: invoked, edge: "urn:t:privacy", source: "o3" }
} as const;
export type Fault = keyof typeof faults;

/** A kernel rule that claims support and a minimal footprint, so only the central D10 check can stop its `apply`. */
const careless = (rule: ExecutableMoveRule, apply: ExecutableMoveRule["apply"], target?: string): readonly MoveRule[] => stage9aRules.map((item) => item !== rule ? item : {
  ...rule,
  candidates: (model, configuration) => rule.candidates(model, configuration).map(({ reason: _reason, ...candidate }) => ({ ...candidate, ...(target ? { target } : {}), supported: true })),
  footprint: (_model, _configuration, candidate) => ({ reads: new Set([candidate.source]), writes: new Set([candidate.source]) }),
  apply
});
const leaveInvoked: ExecutableMoveRule["apply"] = (_model, configuration, candidate) => removeJourney(configuration, candidate.source);

const faultyProducer = (rule: keyof typeof producers, producer: Producer) => primitivesWith({ producers: { ...producers, [rule]: producer } });
const faultyIntent = (construct: keyof typeof typedRulesAt9a.constructs, intent: (real: Intent) => Intent) =>
  typedWith({ ...typedRulesAt9a, constructs: { ...typedRulesAt9a.constructs, [construct]: (world) => intent(typedRulesAt9a.constructs[construct](world)) } });

export const faultyImplementations: Readonly<Record<keyof typeof implementations, Readonly<Record<Fault, Implementation>>>> = {
  kernel9a: {
    omitsSourceDeparture: kernel9aWith(careless(outgoingRule, leaveInvoked)),
    leavesUnrelated: kernel9aWith(careless(outgoingRule, (model, configuration, candidate) => removeJourney(outgoingRule.apply(model, configuration, candidate), "o5"))),
    claimsCompletion: kernel9aWith(careless(outgoingRule, leaveInvoked, "urn:x:saved")),
    ungroundedCancellation: kernel9aWith(careless(transitionRule as ExecutableMoveRule, (model, configuration, candidate) => outgoingRule.apply(model, configuration, { ...candidate, toEntry: "urn:e:signed-out" })))
  },
  typedDelta: {
    omitsSourceDeparture: faultyIntent("outgoing", () => ({ complete: [["o3", "urn:x:help-closed", "to", "urn:out:sign-out"]] })),
    leavesUnrelated: faultyIntent("outgoing", (real) => ({ ...real, leave: [...(real.leave ?? []), ["o6", "from", "urn:out:sign-out"]] })),
    claimsCompletion: faultyIntent("outgoing", () => ({ complete: [["o3", "urn:x:saved", "to", "urn:out:sign-out"]], return: [["o3", "urn:inv:settings", "o2", "urn:x:saved"]] })),
    ungroundedCancellation: faultyIntent("local", (real) => ({ ...real, cancel: [["o3", "departed", "o3"]] }))
  },
  primitives: {
    omitsSourceDeparture: faultyProducer("entry-transition", ({ candidate }) => ({ kind: "exit", occurrence: candidate.source, exit: "urn:x:help-closed" })),
    leavesUnrelated: faultyProducer("entry-transition", ({ candidate }) => ({ kind: "depart", occurrence: "o5", entry: candidate.toEntry! })),
    claimsCompletion: faultyProducer("entry-transition", ({ candidate }) => ({ kind: "exit", occurrence: candidate.source, exit: "urn:x:saved" })),
    ungroundedCancellation: faultyProducer("transition", ({ candidate }) => ({ kind: "depart", occurrence: candidate.source, entry: "urn:e:signed-out" }))
  }
};

export type Refusal = "before application" | "after application" | "not refused";
export const refusal = (verdict: Verdict): Refusal => (verdict.denial ? "before application" : verdict.error !== undefined ? "after application" : "not refused");

const everywhere = (refusal: Refusal) => Object.fromEntries(Object.keys(faults).map((fault) => [fault, refusal])) as Record<Fault, Refusal>;
/** Where each implementation refuses the faults, as measured: careless baseline rules reach application, one unnoticed. */
export const refusedAt = {
  kernel9a: { ...everywhere("after application"), leavesUnrelated: "not refused" },
  typedDelta: everywhere("before application"),
  primitives: everywhere("before application")
} satisfies Record<keyof typeof implementations, Readonly<Record<Fault, Refusal>>>;

type Misdirection = Readonly<{ rule: keyof typeof producers; producer: Producer; situation(models: Models): Situation }>;
const atSite = (models: Models, edge: string, journey: string): Situation => {
  const { site } = references(models);
  return { model: models.invocation, configuration: site, edge, source: occurrenceOf(site, journey) };
};
type Of<K extends Movement["kind"]> = Extract<Movement, { kind: K }>;

/**
 * Primitive intents that misname what their declared edge grounds, beyond the departure faults: the primitives' own
 * Graph authorization must refuse each before application. The other implementations have no producer to misdirect.
 */
export const misdirected = {
  /** Enters another vertex than the Transition's target. */
  enter: {
    rule: "transition", producer: (world) => ({ ...producers.transition(world) as Of<"enter">, vertex: "urn:s:general" }),
    situation: (models) => ({ model: models.stage9a, configuration: invoked, edge: "urn:t:privacy", source: "o3" })
  },
  /** Selects in the CompositionTransition's source instead of its target sibling. */
  select: { rule: "composition", producer: (world) => ({ ...producers.composition(world) as Of<"select">, occurrence: world.candidate.source }), situation: (models) => atSite(models, "urn:ct:replace-body", "urn:j:footer") },
  /** Invokes through another entry than the InvokingTransition's. */
  suspend: { rule: "invocation", producer: (world) => ({ ...producers.invocation(world) as Of<"suspend">, entry: "urn:e:footer" }), situation: (models) => atSite(models, "urn:inv:share", "urn:j:body") },
  /** States no movement for a supported OutgoingTransition. */
  silent: { rule: "entry-transition", producer: () => undefined, situation: (models) => ({ model: models.stage9a, ...signOut() }) }
} satisfies Record<string, Misdirection>;

/** Where the primitives refuse each misdirected intent. */
export const misdirections = (models: Models): Readonly<Record<keyof typeof misdirected, Refusal>> =>
  Object.fromEntries(Object.entries(misdirected).map(([name, { rule, producer, situation }]) =>
    [name, refusal(judge(faultyProducer(rule, producer), situation(models)))])) as Record<keyof typeof misdirected, Refusal>;

/** Where each faulty extension of one implementation is refused. */
export const refusals = (name: keyof typeof implementations, models: Models): Readonly<Record<Fault, Refusal>> => {
  const entries = (Object.keys(faults) as Fault[]).map((fault) => {
    const situation: Situation = { model: models.stage9a, ...faults[fault] };
    return [fault, refusal(judge(faultyImplementations[name][fault], situation))] as const;
  });
  return Object.fromEntries(entries) as Record<Fault, Refusal>;
};
