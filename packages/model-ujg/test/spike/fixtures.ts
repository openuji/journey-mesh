// Fixtures for the intent-driven resolution spike. Reuses existing repository documents and
// test/support helpers wherever possible, adding only minimal in-memory ED documents where a
// spike case requires an extension or synthetic contrast.
import type { UjgDocument } from "../../src/document.js";
import { activeJourneys, emptyConfiguration, type Configuration, type JourneyOccurrence } from "../../src/graph/configuration.js";
import { activateRoot, replaceVertex } from "../../src/graph/scope.js";
import { loadUjgDocumentGraph } from "../../src/imports.js";
import type { UjgModel } from "../../src/model/model.js";
import { buildUjgModel } from "../../src/versions/ed/build.js";
import { documentOf, modelOf } from "../support/documents.js";
import { readFixture, tester, withActor, type JsonDocument } from "../support/observable.js";
import { renameFiles } from "../support/renaming.js";

export { tester };
export { concreteFiles, fileRepresentation, memberOptions } from "../support/concrete.js";
export { files as pageFiles, filesMenu, options as pageOptions, page as filesMenuPage } from "../support/files-page.js";
export { members as renameMembers, model as renameModel, withFiles, withMenu, withSelection } from "../support/renaming.js";

const semantics = new URL("../fixtures/ed/semantics/", import.meta.url);
const executable = new URL("../fixtures/ed/executable/", import.meta.url);

export const loadModel = async (url: URL): Promise<UjgModel> => buildUjgModel(await loadUjgDocumentGraph(url));

const loadWithActor = async (url: URL, rootJourney: string): Promise<UjgModel> =>
  buildUjgModel(await loadUjgDocumentGraph(withActor(await readFixture(url), rootJourney) as unknown as UjgDocument));

export const scheduleModel = await loadWithActor(new URL("schedule.yamlld", semantics), "urn:j:site");
export const progressionModel = await loadWithActor(new URL("progression.yamlld", semantics), "urn:j:site");
export const movesModel = await loadWithActor(new URL("moves.yamlld", semantics), "urn:j:site");
export const invocationModel = await loadWithActor(new URL("invocation.yamlld", semantics), "urn:j:site");
export const conditionalUrl = new URL("example-04-conditional.yamlld", executable);
export const conditionalModel = await loadModel(conditionalUrl);

/** Raw `schedule.yamlld` document with actor and optional node/subjourney reversal (no mutation). */
export async function reversedScheduleModel(): Promise<UjgModel> {
  const doc = structuredClone(await readFixture(new URL("schedule.yamlld", semantics)));
  doc.nodes.reverse();
  for (const node of doc.nodes) {
    const states = node.states as Array<{ subjourneys?: string[] }> | undefined;
    for (const state of states ?? []) state.subjourneys?.reverse();
  }
  return buildUjgModel(await loadUjgDocumentGraph(withActor(doc, "urn:j:site") as unknown as UjgDocument));
}

/** Open `root` and optionally select child entries of `composite` (matching `scenario-resolver.test.ts`). */
export function openPage(
  model: UjgModel,
  entries: Readonly<Record<string, string>> = {},
  root = "urn:e:site",
  composite = "urn:s:page"
): Readonly<{ configuration: Configuration; site: string; select: Readonly<Record<string, string>> }> {
  const { configuration, occurrence } = activateRoot(model.graph, emptyConfiguration, root);
  if (!Object.keys(entries).length) return { configuration, site: occurrence, select: {} };
  const next = replaceVertex(model.graph, configuration, occurrence, { vertex: composite, selection: new Map(Object.entries(entries)) });
  return { configuration: next, site: occurrence, select: entries };
}

export function journeyIn(configuration: Configuration, journey: string): JourneyOccurrence {
  const found = [...configuration.journeys.values()].filter((item) => item.journey === journey);
  if (found.length !== 1) throw new Error(`Expected 1 occurrence of ${journey}, found ${found.length}`);
  return found[0]!;
}

export const activeSummary = (configuration: Configuration): readonly string[] =>
  activeJourneys(configuration).map((item) => `${item.journey}@${item.vertex}${item.member ? `(${item.member.key})` : ""}`).sort();

/** Case E extended: in-memory copy of `rename-files.yamlld` with legal, unrelated Preview, Download, and Search affordances. */
export async function buildRenameFilesExtended(): Promise<UjgModel> {
  const doc = structuredClone(await readFixture(renameFiles));
  const byId = (id: string) => doc.nodes.find((node) => node.id === id)!;
  const appStates = byId("urn:j:app").states as Array<Record<string, unknown>>;
  const frame = appStates.find((state) => state.id === "urn:s:frame")!;
  frame.subjourneys = [...(frame.subjourneys as string[]), "urn:j:search"];

  const fileJourney = byId("urn:j:file");
  (fileJourney.states as Array<Record<string, unknown>>).push({ id: "urn:s:downloaded", type: "State" });
  (fileJourney.transitions as Array<Record<string, unknown>>).push({
    id: "urn:t:download", type: "Transition", from: "urn:s:file-item", to: "urn:s:downloaded", command: "urn:c:download"
  });

  const optionStates = byId("urn:j:options").states as Array<Record<string, unknown>>;
  const option = optionStates.find((state) => state.id === "urn:s:option")!;
  (option.toEntryTransitions as Array<Record<string, unknown>>).push({
    id: "urn:t:preview", type: "InvokingTransition", entrySelector: "urn:selector:preview", command: "urn:c:preview"
  });

  doc.nodes.push(
    {
      id: "urn:j:search", type: "Journey",
      entries: [{ id: "urn:e:search", type: "JourneyEntry", state: "urn:s:search-idle" }],
      states: [{ id: "urn:s:search-idle", type: "State" }, { id: "urn:s:search-results", type: "State" }],
      transitions: [{ id: "urn:t:search", type: "Transition", from: "urn:s:search-idle", to: "urn:s:search-results", command: "urn:c:search" }]
    },
    { id: "urn:selector:preview", type: "EntrySelector", candidateJourneys: ["urn:j:preview"] },
    {
      id: "urn:j:preview", type: "Journey",
      entries: [{ id: "urn:e:preview", type: "JourneyEntry", state: "urn:s:preview" }],
      states: [{ id: "urn:s:preview", type: "State" }],
      exits: [{ id: "urn:x:preview-closed", type: "JourneyExit" }],
      transitions: [{ id: "urn:t:close-preview", type: "Transition", from: "urn:s:preview", to: "urn:x:preview-closed", command: "urn:c:close-preview" }]
    },
    { id: "urn:c:search", type: "Command" },
    { id: "urn:c:download", type: "Command" },
    { id: "urn:c:preview", type: "Command" },
    { id: "urn:c:close-preview", type: "Command" }
  );
  return buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
}

/** Case E cancel outcome: in-memory copy of `rename-files.yamlld` replacing `urn:condition:submit` with `urn:condition:cancel`. */
export async function buildRenameFilesCancel(): Promise<UjgModel> {
  const doc = structuredClone(await readFixture(renameFiles));
  const step = doc.nodes.find((node) => node.id === "urn:step:rename")!;
  step.conditions = ["urn:condition:rename", "urn:condition:cancel"];
  return buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
}

const actorNodes = (journey: string) => [
  { id: "urn:tp:test", type: "Touchpoint", journeys: [journey] },
  { id: "urn:p:tester", type: "Persona", touchpoints: ["urn:tp:test"] }
];

const scenarioNodes = (subject: string, conditions: readonly string[] = []) => [
  { id: "urn:sc:main", type: "Scenario" },
  { id: "urn:st:main", type: "Step", scenario: "urn:sc:main", subject, ...(conditions.length ? { conditions } : {}) }
];

/** Case G (i): two materially different outcomes sharing identical Graph, Scenario, Step, and Conditions. */
export const publishOrDeleteModel = async (reverse = false): Promise<UjgModel> => {
  const transitions = [
    { id: "urn:t:publish", type: "Transition", from: "urn:s:draft", to: "urn:s:published", command: "urn:c:publish" },
    { id: "urn:t:delete", type: "Transition", from: "urn:s:draft", to: "urn:s:deleted", command: "urn:c:delete" }
  ];
  if (reverse) transitions.reverse();
  const doc = documentOf(["graph", "scenario", "surface"],
    {
      id: "urn:j:app", type: "Journey",
      entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:editor" }],
      states: [{ id: "urn:s:editor", type: "CompositeState", label: "Editor", subjourneys: ["urn:j:doc"] }]
    },
    {
      id: "urn:j:doc", type: "Journey",
      entries: [{ id: "urn:e:doc", type: "JourneyEntry", state: "urn:s:draft" }],
      states: [{ id: "urn:s:draft", type: "State" }, { id: "urn:s:published", type: "State" }, { id: "urn:s:deleted", type: "State" }],
      transitions
    },
    { id: "urn:c:publish", type: "Command" },
    { id: "urn:c:delete", type: "Command" },
    ...scenarioNodes("urn:s:editor"),
    ...actorNodes("urn:j:app")
  );
  if (reverse) (doc.nodes as unknown[]).reverse();
  return modelOf(doc);
};

/** Case G (ii): two co-present siblings offering the exact same Command. */
export const sharedCommandSiblingsModel = async (reverse = false): Promise<UjgModel> => {
  const subjourneys = reverse ? ["urn:j:right", "urn:j:left"] : ["urn:j:left", "urn:j:right"];
  const doc = documentOf(["graph", "scenario", "surface"],
    {
      id: "urn:j:app", type: "Journey",
      entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:page" }],
      states: [{ id: "urn:s:page", type: "CompositeState", label: "Page", subjourneys }]
    },
    {
      id: "urn:j:left", type: "Journey",
      entries: [{ id: "urn:e:left", type: "JourneyEntry", state: "urn:s:l0" }],
      states: [{ id: "urn:s:l0", type: "State" }, { id: "urn:s:l1", type: "State" }],
      transitions: [{ id: "urn:t:left-next", type: "Transition", from: "urn:s:l0", to: "urn:s:l1", command: "urn:c:next" }]
    },
    {
      id: "urn:j:right", type: "Journey",
      entries: [{ id: "urn:e:right", type: "JourneyEntry", state: "urn:s:r0" }],
      states: [{ id: "urn:s:r0", type: "State" }, { id: "urn:s:r1", type: "State" }],
      transitions: [{ id: "urn:t:right-next", type: "Transition", from: "urn:s:r0", to: "urn:s:r1", command: "urn:c:next" }]
    },
    { id: "urn:c:next", type: "Command" },
    ...scenarioNodes("urn:s:page"),
    ...actorNodes("urn:j:app")
  );
  if (reverse) (doc.nodes as unknown[]).reverse();
  return modelOf(doc);
};

/** Case G (iii): same Command on two unguarded transitions from the same State, differing by transition/target/Effect. */
export const sharedCommandSameStateModel = async (reverse = false): Promise<UjgModel> => {
  const transitions = [
    { id: "urn:t:open-a", type: "Transition", from: "urn:s:s0", to: "urn:s:a", command: "urn:c:open", effect: "urn:eff:read" },
    { id: "urn:t:open-b", type: "Transition", from: "urn:s:s0", to: "urn:s:b", command: "urn:c:open", effect: "urn:eff:edit" }
  ];
  if (reverse) transitions.reverse();
  const doc = documentOf(["graph", "scenario", "surface", "effect"],
    {
      id: "urn:j:app", type: "Journey",
      entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:page" }],
      states: [{ id: "urn:s:page", type: "CompositeState", label: "Page", subjourneys: ["urn:j:main"] }]
    },
    {
      id: "urn:j:main", type: "Journey",
      entries: [{ id: "urn:e:main", type: "JourneyEntry", state: "urn:s:s0" }],
      states: [{ id: "urn:s:s0", type: "State" }, { id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }],
      transitions
    },
    { id: "urn:c:open", type: "Command" },
    { id: "urn:res:view", type: "EffectResource" },
    { id: "urn:res:draft", type: "EffectResource" },
    { id: "urn:eff:read", type: "Effect", producedResources: ["urn:res:view"] },
    { id: "urn:eff:edit", type: "Effect", producedResources: ["urn:res:draft"] },
    ...scenarioNodes("urn:s:page"),
    ...actorNodes("urn:j:app")
  );
  if (reverse) (doc.nodes as unknown[]).reverse();
  return modelOf(doc);
};

/** Case H: copy of `example-04-conditional.yamlld` adding an unrelated eligible Command and an unrelated ConditionalTransitionSet. */
export async function buildConditionalWithUnrelated(): Promise<UjgModel> {
  const doc = structuredClone(await readFixture(conditionalUrl)) as JsonDocument;
  const account = doc.nodes.find((node) => node.id === "#account")!;
  const addressForm = (account.states as Array<Record<string, unknown>>).find((state) => state.id === "#address-form")!;
  const addressJourney = (addressForm.subjourneys as Array<Record<string, unknown>>)[0]!;
  (addressJourney.states as Array<Record<string, unknown>>).push(
    { id: "#help-shown", type: "State" },
    { id: "#other-a-state", type: "State" },
    { id: "#other-b-state", type: "State" }
  );
  (addressJourney.transitions as Array<Record<string, unknown>>).push(
    { id: "#open-help", type: "Transition", from: "#address-fields", to: "#help-shown", command: "#help", condition: "#help-available" },
    { id: "#other-a", type: "Transition", from: "#address-fields", to: "#other-a-state", command: "#other", condition: "#cond-other-a" },
    { id: "#other-b", type: "Transition", from: "#address-fields", to: "#other-b-state", command: "#other", condition: "#cond-other-b" }
  );
  doc.nodes.push(
    { id: "#help", type: "Command" },
    { id: "#other", type: "Command" },
    { id: "#help-available", type: "Condition" },
    { id: "#cond-other-a", type: "Condition" },
    { id: "#cond-other-b", type: "Condition" },
    { id: "#other-set", type: "ConditionalTransitionSet", conditionTransitions: ["#other-a", "#other-b"] }
  );
  return buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
}

/** Case D required-exit probe: parent has a ConditionalTransitionSet of guarded `fromExit` continuations. */
export const guardedRequiredExitModel = (): Promise<UjgModel> =>
  modelOf(documentOf(["graph", "condition", "surface"],
    {
      id: "urn:j:parent", type: "Journey",
      entries: [{ id: "urn:e:parent", type: "JourneyEntry", state: "urn:s:wrap" }],
      states: [
        { id: "urn:s:wrap", type: "CompositeState", label: "Wrap", subjourneys: ["urn:j:child"] },
        { id: "urn:s:ok", type: "State" },
        { id: "urn:s:err", type: "State" }
      ],
      transitions: [
        { id: "urn:t:after-ok", type: "Transition", from: "urn:s:wrap", fromExit: "urn:x:done", to: "urn:s:ok", condition: "urn:cond:ok" },
        { id: "urn:t:after-err", type: "Transition", from: "urn:s:wrap", fromExit: "urn:x:done", to: "urn:s:err", condition: "urn:cond:err" }
      ]
    },
    {
      id: "urn:j:child", type: "Journey",
      entries: [{ id: "urn:e:child", type: "JourneyEntry", state: "urn:s:c0" }],
      states: [{ id: "urn:s:c0", type: "State" }],
      exits: [{ id: "urn:x:done", type: "JourneyExit" }],
      transitions: [{ id: "urn:t:finish", type: "Transition", from: "urn:s:c0", to: "urn:x:done", command: "urn:c:finish" }]
    },
    { id: "urn:c:finish", type: "Command" },
    { id: "urn:cond:ok", type: "Condition" },
    { id: "urn:cond:err", type: "Condition" },
    { id: "urn:set:after", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:after-ok", "urn:t:after-err"] },
    ...actorNodes("urn:j:parent")
  ));

/** Small single-journey graph builder for Case J path-ambiguity probes. */
const linearForkModel = (
  states: readonly string[],
  edges: readonly Readonly<{ id: string; from: string; to: string; command: string }>[]
): Promise<UjgModel> =>
  modelOf(documentOf(["graph", "surface"],
    {
      id: "urn:j:main", type: "Journey",
      entries: [{ id: "urn:e:main", type: "JourneyEntry", state: states[0]! }],
      states: states.map((id) => ({ id, type: "State" })),
      transitions: edges.map((edge) => ({ type: "Transition", ...edge }))
    },
    ...[...new Set(edges.map((edge) => edge.command))].map((id) => ({ id, type: "Command" })),
    ...actorNodes("urn:j:main")
  ));

/** Case J (i): equal-length diamond (2 vs 2) to `urn:s:goal`. */
export const diamondModel = () => linearForkModel(
  ["urn:s:s0", "urn:s:s1", "urn:s:s2", "urn:s:goal"],
  [
    { id: "urn:t:a1", from: "urn:s:s0", to: "urn:s:s1", command: "urn:c:a1" },
    { id: "urn:t:a2", from: "urn:s:s1", to: "urn:s:goal", command: "urn:c:a2" },
    { id: "urn:t:b1", from: "urn:s:s0", to: "urn:s:s2", command: "urn:c:b1" },
    { id: "urn:t:b2", from: "urn:s:s2", to: "urn:s:goal", command: "urn:c:b2" }
  ]
);

/** Case J (ii): converging diamond meeting at intermediate `urn:s:s3` before `urn:s:goal`. */
export const convergingDiamondModel = () => linearForkModel(
  ["urn:s:s0", "urn:s:s1", "urn:s:s2", "urn:s:s3", "urn:s:goal"],
  [
    { id: "urn:t:a1", from: "urn:s:s0", to: "urn:s:s1", command: "urn:c:a1" },
    { id: "urn:t:a2", from: "urn:s:s1", to: "urn:s:s3", command: "urn:c:a2" },
    { id: "urn:t:b1", from: "urn:s:s0", to: "urn:s:s2", command: "urn:c:b1" },
    { id: "urn:t:b2", from: "urn:s:s2", to: "urn:s:s3", command: "urn:c:b2" },
    { id: "urn:t:finish", from: "urn:s:s3", to: "urn:s:goal", command: "urn:c:finish" }
  ]
);

/** Case J (iii): unequal-length fork (1 vs 2) to `urn:s:goal` — must not silently pick the shorter path. */
export const unequalForkModel = () => linearForkModel(
  ["urn:s:s0", "urn:s:s1", "urn:s:goal"],
  [
    { id: "urn:t:fast", from: "urn:s:s0", to: "urn:s:goal", command: "urn:c:fast" },
    { id: "urn:t:slow1", from: "urn:s:s0", to: "urn:s:s1", command: "urn:c:slow1" },
    { id: "urn:t:slow2", from: "urn:s:s1", to: "urn:s:goal", command: "urn:c:slow2" }
  ]
);

/** Baseline global-frontier probe: sibling A has an ordinary move; sibling B starts inside an unidentified StateCollection. */
export const siblingUnidentifiedArrivalModel = (): Promise<UjgModel> =>
  modelOf(documentOf(["graph", "surface"],
    {
      id: "urn:j:app", type: "Journey",
      entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:page" }],
      states: [{ id: "urn:s:page", type: "CompositeState", label: "Page", subjourneys: ["urn:j:a", "urn:j:b"] }]
    },
    {
      id: "urn:j:a", type: "Journey",
      entries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a0" }],
      states: [{ id: "urn:s:a0", type: "State" }, { id: "urn:s:a1", type: "State" }],
      transitions: [{ id: "urn:t:a1", type: "Transition", from: "urn:s:a0", to: "urn:s:a1", command: "urn:c:a1" }]
    },
    {
      id: "urn:j:b", type: "Journey",
      entries: [{ id: "urn:e:b", type: "JourneyEntry", state: "urn:s:item" }],
      states: [{ id: "urn:s:item", type: "State" }]
    },
    { id: "urn:collection:items", type: "StateCollection", memberState: "urn:s:item", memberTransitions: [] },
    { id: "urn:c:a1", type: "Command" },
    ...actorNodes("urn:j:app")
  ));

/** Case I sibling-arrival probe: sibling A enters a collection (hitting `entering`); sibling B starts unidentified (`arrival`). */
export const siblingArrivalAndEnteringModel = (): Promise<UjgModel> =>
  modelOf(documentOf(["graph", "observability", "surface"],
    {
      id: "urn:j:app", type: "Journey",
      entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:page" }],
      states: [{ id: "urn:s:page", type: "CompositeState", label: "Page", subjourneys: ["urn:j:a", "urn:j:b"] }]
    },
    {
      id: "urn:j:a", type: "Journey",
      entries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a0" }],
      states: [{ id: "urn:s:a0", type: "State" }, { id: "urn:s:item-a", type: "State" }],
      transitions: [{ id: "urn:t:enter-a", type: "Transition", from: "urn:s:a0", to: "urn:s:item-a", command: "urn:c:enter-a" }]
    },
    {
      id: "urn:j:b", type: "Journey",
      entries: [{ id: "urn:e:b", type: "JourneyEntry", state: "urn:s:item-b" }],
      states: [{ id: "urn:s:item-b", type: "State" }]
    },
    { id: "urn:collection:a", type: "StateCollection", memberState: "urn:s:item-a", memberTransitions: [] },
    { id: "urn:collection:b", type: "StateCollection", memberState: "urn:s:item-b", memberTransitions: [] },
    { id: "urn:locator:a-target", type: "CustomLocator" },
    { id: "urn:c:enter-a", type: "Command" },
    ...actorNodes("urn:j:app")
  ));

/** Case I active-invocation probe: an invoked dialog hits an `entering` frontier while its caller stays suspended. */
export const invokedFrontierModel = (): Promise<UjgModel> =>
  modelOf(documentOf(["graph", "observability", "surface"],
    {
      id: "urn:j:host", type: "Journey",
      entries: [{ id: "urn:e:host", type: "JourneyEntry", state: "urn:s:home" }],
      states: [{
        id: "urn:s:home", type: "State",
        toEntryTransitions: [{ id: "urn:inv:pick", type: "InvokingTransition", toEntry: "urn:e:picker", command: "urn:c:pick" }]
      }]
    },
    {
      id: "urn:j:picker", type: "Journey",
      entries: [{ id: "urn:e:picker", type: "JourneyEntry", state: "urn:s:picker-list" }],
      states: [{ id: "urn:s:picker-list", type: "State" }, { id: "urn:s:choice", type: "State" }],
      exits: [{ id: "urn:x:picked", type: "JourneyExit" }],
      transitions: [
        { id: "urn:t:choose", type: "Transition", from: "urn:s:picker-list", to: "urn:s:choice", command: "urn:c:choose" },
        { id: "urn:t:confirm", type: "Transition", from: "urn:s:choice", to: "urn:x:picked", command: "urn:c:confirm" }
      ]
    },
    { id: "urn:collection:choices", type: "StateCollection", memberState: "urn:s:choice", memberTransitions: [] },
    { id: "urn:locator:choice-one", type: "CustomLocator" },
    { id: "urn:c:pick", type: "Command" },
    { id: "urn:c:choose", type: "Command" },
    { id: "urn:c:confirm", type: "Command" },
    ...actorNodes("urn:j:host")
  ));
