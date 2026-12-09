// Structure suites shared by the PoC tests and the mutation check. Each returns its failures: a test asserts an empty
// list for both forms, and the mutation check asserts that every mutant makes at least one suite fail. Expected deltas
// are written out in full, as sets, and both forms must derive exactly them.
import { isDeepStrictEqual } from "node:util";

import type { Configuration } from "../../src/semantics/configuration.js";
import { createKernel } from "../../src/semantics/kernel.js";
import { materialize, outcome, validate, type FrontEnd, type ProblemCategory, type SemanticDelta, type Selection } from "./delta.js";
import { factSet, kernelSupport, mismatchesOf, type FixtureCorpus } from "./harness.js";
import {
  deferredContinuation, invoked, loadModels, nested, otherAccount, pocCorpus, sourceSide, twoTrees, xEdge, type DeltaFacts, type Form, type Models
} from "./scenarios.js";

export type Context = Readonly<{ models: Models; pocCorpus: readonly FixtureCorpus[] }>;

export const contextOf = async (): Promise<Context> => {
  const models = await loadModels();
  return { models, pocCorpus: await pocCorpus(models) };
};
export type Suite = (form: Form, context: Context) => readonly string[];

export const differs = (label: string, actual: unknown, expected: unknown) =>
  (isDeepStrictEqual(actual, expected) ? [] : [`${label}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`]);
const facts = (delta: SemanticDelta) => factSet(delta);
const expected = (text: string) => text.trim().split(/\s+(?=[a-z]\w*\()/).sort();

/** Journey and CompositeState occurrences as comparable lines. */
export const occurrences = (configuration: Configuration | undefined) => configuration && [
  ...[...configuration.journeys.values()].map((item) =>
    [item.id, item.journey, item.vertex, item.vertexOccurrence, ...(item.invokedFrom ? ["from", item.invokedFrom.source] : []), ...(item.parentScope ? ["in", item.parentScope] : [])].join(" ")),
  ...[...configuration.composites.values()].map((item) => ["composite", item.id, item.composite, ...item.children].join(" "))
].sort();

const signOut = (source: string): Selection => ({ edge: "urn:out:sign-out", source });
const save = { edge: "urn:t:save", source: "o3" }, cancel = { edge: "urn:t:cancel", source: "o3" };

/** Save, Cancel, the Escape ShortcutStep of Cancel, and Sign out in the Stage 9a reference experience. */
export const stage9aSuite: Suite = (form, { models }) => {
  const model = models.stage9a;
  const kernel = createKernel(model);
  const opened = kernel.open({ entry: "urn:e:signed-in" });
  const kernelInvoked = kernel.apply(opened, kernel.candidates(opened).find((item) => item.edge === "urn:inv:settings")!);
  const kernelSignOut = kernel.candidates(kernelInvoked).find((item) => item.edge === "urn:out:sign-out")!;
  const escape = [...model.materializations.values()].find((item) => item.steps.some((step) => model.materializationSteps.get(step)?.kind === "shortcut"))!;
  const [saved, dismissed, escaped, departed] = [save, cancel, { edge: escape.transition, source: "o3" }, signOut("o3")].map((selection) => outcome(form.stage9a, model, invoked, selection));
  const stage9 = outcome(form.stage9, model, invoked, signOut("o3"));
  const lifecycle = (result: typeof saved) => ({ ...result.evidence, invocationReturn: { ...result.evidence?.invocationReturn, exit: undefined } });
  return [
    ...differs("hand-built invoked configuration", occurrences(invoked), occurrences(kernelInvoked)),
    ...differs("kernel Sign out", [kernelSignOut.supported, kernelSupport(model, kernelSignOut.reason ?? "").category], [false, "cancelsInvocation"]),
    ...differs("Stage 9 Sign out", [stage9.denial?.kind, stage9.support?.category], ["unsupported", "cancelsInvocation"]),
    ...differs("Save delta", facts(saved.derivation.delta), expected(`
      complete(o3, urn:x:saved, to, urn:t:save) leave(o3, orphaned, o4) leave(o4, from, urn:t:save) reads(o3) resume(o2, returned, o3)
      retain(o2) return(o3, urn:inv:settings, o2, urn:x:saved) writes(o3)`)),
    ...differs("Cancel delta", facts(dismissed.derivation.delta), expected(`
      complete(o3, urn:x:dismissed, to, urn:t:cancel) leave(o3, orphaned, o4) leave(o4, from, urn:t:cancel) reads(o3) resume(o2, returned, o3)
      retain(o2) return(o3, urn:inv:settings, o2, urn:x:dismissed) writes(o3)`)),
    ...differs("Escape performs the Cancel Transition", escape.transition, "urn:t:cancel"),
    ...differs("Escape derivation", escaped.derivation, dismissed.derivation),
    ...differs("Save and Cancel lifecycle", lifecycle(saved), lifecycle(dismissed)),
    ...differs("Save evidence", [saved.evidence, occurrences(saved.after)], [
      { removed: ["o3"], entered: [], retained: ["o1"], invocationReturn: { edge: "urn:inv:settings", source: "o2", exit: "urn:x:saved" } },
      ["o1 urn:j:account urn:s:signed-in o2"]]),
    ...differs("Sign out delta", facts(departed.derivation.delta), expected(`
      cancel(o3, departed, o3) enterRoot(urn:e:signed-out, urn:out:sign-out, none) leave(o1, orphaned, o2) leave(o2, cancelled, o3)
      leave(o3, orphaned, o4) leave(o4, from, urn:out:sign-out) reads(o3) writes(o1) writes(o3)`)),
    ...differs("Sign out outcome", [departed.denial, departed.problems, departed.evidence, occurrences(departed.after)], [
      undefined, [], { removed: ["o1", "o3"], entered: ["o5"], retained: [] }, ["o5 urn:j:account urn:s:signed-out o6"]])
  ];
};

/** Propagation through nested invocations from both sides (spec 365, 367, 405) and continuation discard (spec 345). */
export const nestedSuite: Suite = (form, { models }) => {
  const innerSignOut = outcome(form.stage9a, models.stage9a, nested, signOut("o5"));
  const closeHelp = outcome(form.stage9a, models.stage9a, nested, { edge: "urn:t:close-help", source: "o5" });
  const replace = { edge: "urn:ct:replace-body", source: "o5" };
  const replaced = outcome(form.stage9a, models.invocation, sourceSide, replace);
  const discarded = outcome(form.stage9a, models.invocation, deferredContinuation, { edge: "urn:out:escape", source: "o7" });
  return [
    ...differs("nested Sign out delta", facts(innerSignOut.derivation.delta), expected(`
      cancel(o3, departed, o3) cancel(o5, departed, o5) enterRoot(urn:e:signed-out, urn:out:sign-out, none) leave(o1, orphaned, o2)
      leave(o2, cancelled, o3) leave(o3, orphaned, o4) leave(o4, cancelled, o5) leave(o5, orphaned, o6) leave(o6, from, urn:out:sign-out)
      reads(o5) writes(o1) writes(o3) writes(o5)`)),
    ...differs("nested Sign out outcome", [innerSignOut.problems, occurrences(innerSignOut.after)], [[], ["o7 urn:j:account urn:s:signed-out o8"]]),
    ...differs("nested completion delta", facts(closeHelp.derivation.delta), expected(`
      complete(o5, urn:x:help-closed, to, urn:t:close-help) leave(o5, orphaned, o6) leave(o6, from, urn:t:close-help) reads(o5)
      resume(o4, returned, o5) retain(o4) return(o5, urn:inv:help, o4, urn:x:help-closed) writes(o5)`)),
    ...differs("nested completion outcome", [closeHelp.problems, occurrences(closeHelp.after)], [[],
      ["o1 urn:j:account urn:s:signed-in o2", "o3 urn:j:settings urn:s:general o4 from o2"]]),
    ...differs("source-side delta", facts(replaced.derivation.delta), expected(`
      cancel(o7, sourceDeparted, o4) cancel(o9, sourceDeparted, o8) leave(o10, contained, o9) leave(o4, toEntry, urn:ct:replace-body)
      leave(o7, cancelled, o7) leave(o8, contained, o7) leave(o9, cancelled, o9) reads(o3) reads(o5) retain(o2) retain(o3) retain(o5)
      retain(o6) selectVertex(o3, urn:s:alt, urn:e:body-alt) writes(o3) writes(o7) writes(o9)`)),
    ...differs("source-side binding verdict", [replaced.denial, replaced.support?.category], [{ kind: "constraint", scope: "o7" }, "writesSuspendedSource"]),
    ...differs("source-side validated materialization", [validate(models.invocation, sourceSide, replace, replaced.derivation.delta),
      occurrences(materialize(models.invocation, sourceSide, replaced.derivation.delta))], [[], [
      "composite o2 urn:s:page o3 o5", "o1 urn:j:site urn:s:page o2", "o3 urn:j:body urn:s:alt o11 in o2", "o5 urn:j:footer urn:s:footer-comp o6 in o2"]]),
    ...differs("discard delta", facts(discarded.derivation.delta), expected(`
      cancel(o7, departed, o7) discard(o1, urn:t:footer-left, cancelled, o7) enterRoot(urn:e:other, urn:out:escape, none)
      leave(o1, orphaned, o2) leave(o2, enclosing, o3) leave(o3, orphaned, o4) leave(o4, cancelled, o7) leave(o5, contained, o2)
      leave(o6, contained, o5) leave(o7, orphaned, o8) leave(o8, from, urn:out:escape) reads(o7) writes(o1) writes(o3) writes(o5) writes(o7)`)),
    ...differs("discard outcome", [discarded.problems, occurrences(discarded.after)], [[], ["o9 urn:j:other urn:s:other o10"]])
  ];
};

type Negative = Readonly<{
  name: string; model?: keyof Models; configuration: Configuration; selection: Selection;
  facts?: DeltaFacts; tamper?: (delta: SemanticDelta) => SemanticDelta; problem?: ProblemCategory; verdict?: string;
}>;

const privacy = { edge: "urn:t:privacy", source: "o3" };

/** Fabrications a faulty construct rule could add, one removal, and two selections the binding must refuse. */
export const negatives: readonly Negative[] = [
  { name: "fabricated JourneyExit completion", configuration: invoked, selection: privacy, facts: { complete: [["o3", "urn:x:saved", "to", "urn:t:privacy"]] }, problem: "fabricatedCompletion", verdict: "fabricatedCompletion" },
  { name: "fabricated cancellation", configuration: invoked, selection: privacy, facts: { cancel: [["o3", "departed", "o3"]] }, problem: "fabricatedCancellation" },
  { name: "Sign out claiming to cancel an unrelated invocation", configuration: twoTrees, selection: signOut("o3"), facts: { cancel: [["o7", "sourceDeparted", "o2"]] }, problem: "fabricatedCancellation" },
  { name: "movement from a suspended occurrence", configuration: invoked, selection: { edge: "urn:inv:settings", source: "o1" }, problem: "suspendedOrigin", verdict: "suspendedOrigin" },
  {
    name: "incomplete CompositeState departure", model: "invocation", configuration: deferredContinuation, selection: { edge: "urn:out:escape", source: "o7" },
    tamper: (delta) => ({ ...delta, leave: delta.leave.filter(([occurrence]) => occurrence !== "o5") }), problem: "incompleteDeparture"
  },
  { name: "retention of the left source", configuration: invoked, selection: signOut("o3"), facts: { retain: [["o2"]] }, problem: "leftAndRetained", verdict: "leftAndRetained" },
  { name: "removal of an unrelated occurrence", configuration: otherAccount, selection: signOut("o3"), facts: { leave: [["o6", "from", "urn:out:sign-out"]] }, problem: "ungroundedDeparture" },
  { name: "ambiguous existing destination", configuration: otherAccount, selection: signOut("o3"), verdict: "occupiedDestination" },
  { name: "spurious return evidence", configuration: invoked, selection: signOut("o3"), facts: { return: [["o3", "urn:inv:settings", "o2", "urn:x:dismissed"]] }, problem: "spuriousReturn", verdict: "spuriousReturn" }
];

const tampered = (front: FrontEnd, tamper: (delta: SemanticDelta) => SemanticDelta): FrontEnd =>
  ({ name: front.name, derive: (...input) => { const derivation = front.derive(...input); return { ...derivation, delta: tamper(derivation.delta) }; } });

function frontOf(form: Form, negative: Negative): FrontEnd {
  if (negative.facts) return form.withFacts(negative.facts);
  return negative.tamper ? tampered(form.stage9a, negative.tamper) : form.stage9a;
}

export const negativeSuite: Suite = (form, { models }) => negatives.flatMap((negative) => {
  const result = outcome(frontOf(form, negative), models[negative.model ?? "stage9a"], negative.configuration, negative.selection);
  const { violation, prohibited, unsupported } = result.derivation.verdicts;
  const verdicts = [...violation, ...prohibited, ...unsupported].map(([category]) => category);
  return [
    ...(result.after ? [`${negative.name}: materialized`] : []),
    ...(negative.problem && !result.problems.some((item) => item.category === negative.problem) ? [`${negative.name}: no ${negative.problem} in ${JSON.stringify(result.problems)}`] : []),
    ...(negative.verdict && !verdicts.includes(negative.verdict) ? [`${negative.name}: no ${negative.verdict} verdict in ${JSON.stringify(verdicts)}`] : [])
  ];
});

/** A test-only direct-intent producer with no UJG term triggers cancellation through the unchanged shared closure. */
export const extensibilitySuite: Suite = (form, { models }) => {
  const selection = { edge: xEdge, source: "o3" };
  const result = outcome(form.withX(), models.stage9a, invoked, selection);
  const plain = form.stage9a.derive(models.stage9a, invoked, selection);
  return [
    ...differs("XTransition delta", facts(result.derivation.delta), expected(`
      cancel(o3, departed, o3) leave(o1, orphaned, o2) leave(o2, cancelled, o3) leave(o3, orphaned, o4) leave(o4, from, ${xEdge})
      reads(o3) writes(o1) writes(o3)`)),
    ...differs("only the direct intent is undeclared", result.problems.map((item) => item.category), ["undeclaredMovement"]),
    ...differs("no intent without the producer", facts(plain.delta), ["reads(o3)"])
  ];
};

/** Stage 9 parity with the kernel beyond the mechanical corpus: the Stage 9a fixture and the continuation chain. */
export const pocParitySuite: Suite = (form, { pocCorpus: corpus }) => mismatchesOf(form.stage9, corpus, 5);

/** Cheap suites first; the whole-corpus parity runs only for mutants they all miss. */
export const suites = {
  stage9a: stage9aSuite, nested: nestedSuite, negatives: negativeSuite, extensibility: extensibilitySuite, pocParity: pocParitySuite
} satisfies Record<string, Suite>;
