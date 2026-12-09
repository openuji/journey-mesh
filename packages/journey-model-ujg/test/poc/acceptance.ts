// The Stage 9a scope written once (tmp/stage9a.md §4–§8), as cases every implementation must pass. Configurations
// before a departure come from the production kernel, which performs every other movement the same way at Stage 9.
import type { Id, UjgModel } from "../../src/model/model.js";
import type { Configuration, OccurrenceId } from "../../src/semantics/configuration.js";
import { createKernel, type SemanticKernel } from "../../src/semantics/kernel.js";
import { invoked, otherAccount, type Models } from "./scenarios.js";
import { discover, type Implementation, type Verdict } from "./stage9a.js";
import { differs, occurrences } from "./suites.js";

const sorted = (values: Iterable<string>) => [...values].sort();

/** The facets of a verdict the cases state, in UJG terms. */
export const summary = (verdict: Verdict) => ({
  denial: verdict.denial?.kind, scope: verdict.denial?.scope, support: verdict.support?.category,
  reads: sorted(verdict.footprint.reads), writes: sorted(verdict.footprint.writes),
  after: occurrences(verdict.move?.after), removed: verdict.move && sorted(verdict.move.removed), entered: verdict.move && sorted(verdict.move.entered),
  retained: verdict.move && sorted(verdict.move.retained), invocationReturn: verdict.move?.invocationReturn, error: verdict.error !== undefined
});
type Expectation = Partial<ReturnType<typeof summary>>;

export type Situation = Readonly<{ model: UjgModel; configuration: Configuration; edge: Id; source: OccurrenceId }>;
type Case = Readonly<{ name: string; situation: Situation; expect: Expectation }>;

/** The candidate a situation selects, as the shared discovery offers it, suspended origins included. */
export const candidateIn = ({ model, configuration, edge, source }: Situation) =>
  discover(model, configuration).find((item) => item.edge === edge && item.source === source)!;

export const judge = (implementation: Implementation, situation: Situation): Verdict =>
  implementation.create(situation.model)(situation.configuration, candidateIn(situation));

const take = (kernel: SemanticKernel, configuration: Configuration, edge: Id) =>
  kernel.apply(configuration, kernel.candidates(configuration).find((item) => item.edge === edge)!);
export const occurrenceOf = (configuration: Configuration, journey: Id) => [...configuration.journeys.values()].find((item) => item.journey === journey)!.id;

/**
 * The reference configurations: Settings invoked from Account, at privacy, at its Security CompositeState, with Panel
 * exited; the unowned root Frame; the invocation fixture's page with a composed footer, before and after Share.
 */
export function references(models: Models) {
  const kernel = createKernel(models.stage9a);
  const security = take(kernel, invoked, "urn:t:security");
  const page = createKernel(models.invocation);
  const site = page.open({ entry: "urn:e:site", select: { "urn:j:footer": "urn:e:footer-comp" } });
  return {
    invoked, privacy: take(kernel, invoked, "urn:t:privacy"), security, panelDone: take(kernel, security, "urn:t:panel-done"), otherAccount,
    frame: kernel.open({ entry: "urn:s:frame" }), site, shared: take(page, site, "urn:inv:share")
  };
}

export function cases(models: Models): readonly Case[] {
  const { invoked: settings, privacy, security, panelDone, otherAccount: ambiguous, frame, shared } = references(models);
  const at = (configuration: Configuration, edge: Id, source: OccurrenceId, model = models.stage9a): Situation => ({ model, configuration, edge, source });
  const escape = [...models.stage9a.materializations.values()].find((item) => item.steps.some((step) => models.stage9a.materializationSteps.get(step)?.kind === "shortcut"))!;
  const returned = (exit: Id): Expectation => ({
    after: ["o1 urn:j:account urn:s:signed-in o2"], removed: ["o3"], entered: [], retained: ["o1"], reads: ["o3"], writes: ["o3"],
    invocationReturn: { edge: "urn:inv:settings", source: "o2", exit }
  });
  const status = (configuration: Configuration) => occurrenceOf(configuration, "urn:j:status");
  return [
    {
      name: "Sign out leaves Settings and Account and enters a fresh Account at signed-out, with no return (§5)", situation: at(settings, "urn:out:sign-out", "o3"),
      expect: { denial: undefined, support: undefined, reads: ["o3"], writes: ["o1", "o3"], after: ["o5 urn:j:account urn:s:signed-out o6"], removed: ["o1", "o3"], entered: ["o5"], retained: [], invocationReturn: undefined }
    },
    { name: "Save completes Settings through its own JourneyExit and resumes the exact source", situation: at(settings, "urn:t:save", "o3"), expect: returned("urn:x:saved") },
    { name: "Cancel completes Settings through its own JourneyExit", situation: at(settings, "urn:t:cancel", "o3"), expect: returned("urn:x:dismissed") },
    { name: "Escape, a ShortcutStep of Cancel, is the Cancel Transition and no Graph cancellation", situation: at(settings, escape.transition, "o3"), expect: returned("urn:x:dismissed") },
    { name: "navigation to a different Journey", situation: at(settings, "urn:out:home", "o3"), expect: { after: ["o5 urn:j:home urn:s:home o6"], removed: ["o1", "o3"] } },
    { name: "explicit re-entry of the invoked Journey as a fresh, non-invoked occurrence (§6)", situation: at(privacy, "urn:out:restart-settings", "o3"), expect: { after: ["o6 urn:j:settings urn:s:general o7"], removed: ["o1", "o3"] } },
    { name: "same-State re-entry of the retained source's State with fresh identities (§4)", situation: at(privacy, "urn:out:account", "o3"), expect: { after: ["o6 urn:j:account urn:s:signed-in o7"], removed: ["o1", "o3"] } },
    {
      name: "departure from a CompositeState nested in the invoked Journey (§4)", situation: at(security, "urn:out:sign-out", status(security)),
      expect: { writes: ["o1", "o3", "o6", "o8"], after: ["o10 urn:j:account urn:s:signed-out o11"], removed: ["o1", "o3", "o6", "o8"] }
    },
    {
      name: "departure from an unowned root CompositeState leaves every child (Stage 9 root scope)", situation: at(frame, "urn:out:sign-out", status(frame)),
      expect: { writes: ["o2", "o4"], after: ["o6 urn:j:account urn:s:signed-out o7"], removed: ["o2", "o4"], retained: [] }
    },
    { name: "an existing destination outside the departure set stays ambiguous (§6)", situation: at(ambiguous, "urn:out:sign-out", "o3"), expect: { denial: "unsupported", support: "occupiedDestination" } },
    { name: "a nested destination stays unsupported (§6)", situation: at(security, "urn:out:restart-panel", occurrenceOf(security, "urn:j:panel")), expect: { denial: "unsupported", support: "occupiedDestination" } },
    { name: "a commandless OutgoingTransition stays unsupported (§4)", situation: at(settings, "urn:out:quiet-sign-out", "o3"), expect: { denial: "unsupported", support: "commandless" } },
    { name: "the suspended source never originates a movement (§8)", situation: at(settings, "urn:inv:settings", "o1"), expect: { denial: "not-offered" } },
    { name: "a pending required continuation inside the invoked Journey takes precedence (§8)", situation: at(panelDone, "urn:out:sign-out", status(panelDone)), expect: { denial: "required" } },
    {
      name: "source-side cancellation by a sibling's CompositionTransition stays refused (§4, §8)",
      situation: at(shared, "urn:ct:replace-body", occurrenceOf(shared, "urn:j:footer"), models.invocation),
      expect: { denial: "constraint", scope: occurrenceOf(shared, "urn:j:dialog"), support: "writesSuspendedSource" }
    },
    {
      name: "source-side cancellation by leaving the retained CompositeState stays refused (§4, spec 341)",
      situation: at(shared, "urn:t:leave-page", occurrenceOf(shared, "urn:j:site"), models.invocation),
      expect: { denial: "constraint", scope: occurrenceOf(shared, "urn:j:dialog"), support: "writesSuspendedSource" }
    }
  ];
}

/** The failures of one implementation on the shared acceptance suite. */
export function acceptance(implementation: Implementation, models: Models): readonly string[] {
  return cases(models).flatMap(({ name, situation, expect }) => {
    const actual = summary(judge(implementation, situation));
    const stated = Object.fromEntries(Object.keys(expect).map((key) => [key, actual[key as keyof Expectation]]));
    return differs(`${implementation.name}: ${name}`, stated, expect);
  });
}
