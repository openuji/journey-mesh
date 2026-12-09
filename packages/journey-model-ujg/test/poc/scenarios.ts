// Hand-built configurations beyond the kernel's reach, and the front-end forms the suites run against. Occurrence
// identities are written out so expectations can name them; `configurationOf` uses the existing allocator types.
import type { UjgModel } from "../../src/model/model.js";
import {
  emptyConfiguration, withComposite, withJourney, type CompositeOccurrence, type Configuration, type JourneyOccurrence
} from "../../src/semantics/configuration.js";
import { declarative } from "./declarative/front.js";
import { stage9aRules, stage9Rules, type RuleSet } from "./declarative/rules.js";
import { without, type DeltaKind, type FrontEnd, type Tuple } from "./delta.js";
import { buildCorpus, exploreFrom, loadModel, type FixtureCorpus } from "./harness.js";
import { closure, stage9, stage9a, typed, type Producer, type TypedRules } from "./typed/front.js";

export type DeltaFacts = Partial<Record<DeltaKind, readonly Tuple[]>>;

/** One front-end form under test, at the Stage 9 and Stage 9a subsets, and with test-only direct intent added. */
export type Form = Readonly<{
  name: string;
  stage9: FrontEnd;
  stage9a: FrontEnd;
  /** Stage 9a plus constant direct intent: what a faulty construct rule would fabricate. */
  withFacts(facts: DeltaFacts): FrontEnd;
  /** Stage 9a plus the test-only XTransition producer, with every other rule unchanged. */
  withX(): FrontEnd;
}>;

/** A test-only movement, no UJG term: it leaves the source's current vertex occurrence and enters nothing. */
export const xEdge = "urn:poc:x";
export const xRules: RuleSet = { "x.leave": `leave(V, from, "${xEdge}") :- selected("${xEdge}", J), at(J, _, V)` };
export const xProducer: Producer = (world) => (world.selection.edge === xEdge && world.source ? { leave: [[world.source.vertexOccurrence, "from", xEdge]] } : {});

const constantRules = (facts: DeltaFacts): RuleSet => Object.fromEntries(Object.entries(facts).flatMap(([kind, tuples]) =>
  tuples.map((tuple, index) => [`fabricated ${kind} ${index}`, `${kind}(${tuple.map((term) => JSON.stringify(term)).join(", ")}) :- selected(_, _)`])));

/** The declarative form without the named rules; `stage9Rules` declares relations a dropped rule alone derived. */
export function declarativeForm(drop: readonly string[] = []): Form {
  const [rules9, rules9a] = [stage9Rules, stage9aRules].map((rules) => without(rules, ...drop));
  const front = (rules: RuleSet) => declarative(rules, stage9Rules);
  return {
    name: "declarative", stage9: front(rules9), stage9a: front(rules9a),
    withFacts: (facts) => front({ ...rules9a, ...constantRules(facts) }),
    withX: () => front({ ...rules9a, ...xRules })
  };
}

/** The typed form without the named closure steps. */
export function typedForm(drop: readonly string[] = []): Form {
  const [rules9, rules9a] = [stage9, stage9a].map((rules): TypedRules => ({ ...rules, closure: without(closure, ...drop) }));
  const withProducer = (name: string, producer: Producer) => typed({ ...rules9a, constructs: { ...rules9a.constructs, [name]: producer } });
  return {
    name: "typed", stage9: typed(rules9), stage9a: typed(rules9a),
    withFacts: (facts) => withProducer("fabricated", () => facts),
    withX: () => withProducer("x", xProducer)
  };
}

type Occurrence = Omit<JourneyOccurrence, "status"> & Partial<Pick<JourneyOccurrence, "status">>;

/** A configuration from written-out occurrences; the allocator continues after the highest identity. */
export function configurationOf(journeys: readonly Occurrence[], composites: readonly CompositeOccurrence[] = []): Configuration {
  const identities = journeys.flatMap((item) => [item.id, item.vertexOccurrence]).map((id) => Number(id.slice(1)));
  let configuration: Configuration = { ...emptyConfiguration, next: Math.max(...identities) + 1 };
  for (const item of journeys) configuration = withJourney(configuration, { status: "active", ...item });
  for (const item of composites) configuration = withComposite(configuration, item);
  return configuration;
}

export type Models = Readonly<{ stage9a: UjgModel; invocation: UjgModel; moves: UjgModel }>;

export const stage9aFixture = new URL("./fixtures/stage9a.yamlld", import.meta.url);

export const loadModels = async (): Promise<Models> => ({
  stage9a: await loadModel(stage9aFixture),
  invocation: await loadModel(new URL("../fixtures/ed/semantics/invocation.yamlld", import.meta.url)),
  moves: await loadModel(new URL("../fixtures/ed/semantics/moves.yamlld", import.meta.url))
});

// Stage 9a reference experience (tmp/stage9a.md §5): A1 = o1 at S1 = o2, Settings I1 = o3 invoked from S1.
const account = (id: string, vertexOccurrence: string): Occurrence =>
  ({ id, journey: "urn:j:account", entry: "urn:e:signed-in", vertex: "urn:s:signed-in", vertexOccurrence });
const settings = (id: string, vertexOccurrence: string, source: string): Occurrence =>
  ({ id, journey: "urn:j:settings", entry: "urn:e:settings", vertex: "urn:s:general", vertexOccurrence, invokedFrom: { edge: "urn:inv:settings", source } });

export const invoked = configurationOf([account("o1", "o2"), settings("o3", "o4", "o2")]);
/** A second, unrelated Account tree with its own invocation: outside any Sign-out departure from o3. */
export const twoTrees = configurationOf([account("o1", "o2"), settings("o3", "o4", "o2"), account("o5", "o6"), settings("o7", "o8", "o6")]);
/** A second Account occurrence outside the departure set: Sign out's destination Journey is ambiguous. */
export const otherAccount = configurationOf([account("o1", "o2"), settings("o3", "o4", "o2"), account("o5", "o6")]);
/** An unrelated Home root beside the reference invocation: no Sign-out departure from o3 may leave it. */
export const withHome = configurationOf([
  account("o1", "o2"), settings("o3", "o4", "o2"), { id: "o5", journey: "urn:j:home", entry: "urn:e:home", vertex: "urn:s:home", vertexOccurrence: "o6" }
]);
/** Help invoked from Settings: a nested invocation the binding cannot reach. */
export const nested = configurationOf([
  account("o1", "o2"), settings("o3", "o4", "o2"),
  { id: "o5", journey: "urn:j:help", entry: "urn:e:help", vertex: "urn:s:topics", vertexOccurrence: "o6", invokedFrom: { edge: "urn:inv:help", source: "o4" } }
]);

// The Stage 6a invocation fixture: site o1 at the Page CompositeState o2 with body o3 and footer o5.
const site: Occurrence = { id: "o1", journey: "urn:j:site", entry: "urn:e:site", vertex: "urn:s:page", vertexOccurrence: "o2" };
const page: CompositeOccurrence = { id: "o2", composite: "urn:s:page", parentJourney: "o1", children: ["o3", "o5"] };

/** Body's dialog o7 invokes Other o9 (nested); the footer can replace body's suspended source. */
export const sourceSide = configurationOf([
  site,
  { id: "o3", journey: "urn:j:body", entry: "urn:e:body-nested-inv", vertex: "urn:s:nested-inv-trigger", vertexOccurrence: "o4", parentScope: "o2" },
  { id: "o5", journey: "urn:j:footer", entry: "urn:e:footer-comp", vertex: "urn:s:footer-comp", vertexOccurrence: "o6", parentScope: "o2" },
  { id: "o7", journey: "urn:j:dialog", entry: "urn:e:dlg-nested", vertex: "urn:s:dlg-nested", vertexOccurrence: "o8", invokedFrom: { edge: "urn:inv:nested", source: "o4" } },
  { id: "o9", journey: "urn:j:other", entry: "urn:e:other", vertex: "urn:s:other", vertexOccurrence: "o10", invokedFrom: { edge: "urn:inv:inner", source: "o8" } }
], [page]);

/** The moves fixture's wizard inside the site: a step exit continues through the body's exit into the site (spec 109). */
export const continuationChain = configurationOf([
  { id: "o1", journey: "urn:j:site", entry: "urn:e:site", vertex: "urn:s:page", vertexOccurrence: "o2" },
  { id: "o3", journey: "urn:j:header", entry: "urn:e:header", vertex: "urn:s:home", vertexOccurrence: "o4", parentScope: "o2" },
  { id: "o5", journey: "urn:j:body", entry: "urn:e:body-wizard", vertex: "urn:s:wizard", vertexOccurrence: "o6", parentScope: "o2" },
  { id: "o7", journey: "urn:j:steps", entry: "urn:e:steps", vertex: "urn:s:step", vertexOccurrence: "o8", parentScope: "o6" }
], [{ ...page, children: ["o3", "o5"] }, { id: "o6", composite: "urn:s:wizard", parentJourney: "o5", children: ["o7"] }]);

/** Corpora beyond the mechanical one: the Stage 9a fixture's openings and the hand-built continuation chain. */
export const pocCorpus = async (models: Models): Promise<readonly FixtureCorpus[]> =>
  [...await buildCorpus([stage9aFixture]), exploreFrom("moves continuation chain", models.moves, [continuationChain])];

/** Body's dialog o7 is invoked from o4 while the sibling footer o5 stays active (spec 343). */
export const siblingDuringInvocation = configurationOf([
  site,
  { id: "o3", journey: "urn:j:body", entry: "urn:e:body", vertex: "urn:s:home", vertexOccurrence: "o4", parentScope: "o2" },
  { id: "o5", journey: "urn:j:footer", entry: "urn:e:footer-active", vertex: "urn:s:footer-0", vertexOccurrence: "o6", parentScope: "o2" },
  { id: "o7", journey: "urn:j:dialog", entry: "urn:e:dialog", vertex: "urn:s:dialog", vertexOccurrence: "o8", invokedFrom: { edge: "urn:inv:share", source: "o4" } }
], [page]);

/** The exited footer's parent continuation is deferred while body's dialog o7 is active (spec 345). */
export const deferredContinuation = configurationOf([
  site,
  { id: "o3", journey: "urn:j:body", entry: "urn:e:body-outgoing", vertex: "urn:s:outgoing-trigger", vertexOccurrence: "o4", parentScope: "o2" },
  { id: "o5", journey: "urn:j:footer", entry: "urn:e:footer-exit", vertex: "urn:x:footer-done", vertexOccurrence: "o6", parentScope: "o2", status: "exited" },
  { id: "o7", journey: "urn:j:dialog", entry: "urn:e:dlg-outgoing", vertex: "urn:s:dlg-outgoing", vertexOccurrence: "o8", invokedFrom: { edge: "urn:inv:outgoing", source: "o4" } }
], [page]);
