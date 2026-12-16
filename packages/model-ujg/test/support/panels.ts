// Small documents whose States are members of a collection, for what a resolution has to ask a page before it can go on:
// regions of one frame, some of them behind a movement, resolved as a binding resolves them.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { edContext } from "../ed-fixtures.js";
import { acquire, exact, type Iteration, type Page } from "./files-page.js";
import { observable, withActor, type JsonDocument } from "./observable.js";

/** A region is its States in order, each with the command that leads on to the next, if any. */
export type Regions = Readonly<Record<string, readonly (readonly [string, string?])[]>>;

/** The regions that the command `open` leads to, and those that are current beside it as soon as the frame is. */
export type Panel = Readonly<{ behind?: Regions; beside?: Regions }>;

/** The States that are members of a collection, by the name they are written with. */
const collections: Readonly<Record<string, string>> = { row: "urn:col:rows", story: "urn:col:stories", option: "urn:col:options" };

const scenario = "urn:scenario:panel";

const state = (name: string) => ({ id: `urn:s:${name}`, type: "State" });
const journey = (name: string, states: readonly Readonly<{ id: string; type: string }>[], transitions: readonly object[] = []) => ({
  id: `urn:j:${name}`, type: "Journey", defaultEntry: `urn:e:${name}`, states, transitions,
  entries: [{ id: `urn:e:${name}`, type: "JourneyEntry", state: states[0]!.id }]
});
const composite = (name: string, journeys: readonly string[]) => ({ ...state(name), type: "CompositeState", label: name, subjourneys: journeys.map((item) => `urn:j:${item}`) });
const move = (from: string, to: string, command: string) => ({ id: `urn:t:${command}`, type: "Transition", from: `urn:s:${from}`, to: `urn:s:${to}`, command: `urn:c:${command}` });
const region = ([name, items]: [string, Regions[string]]) => journey(name, items.map(([item]) => state(item)),
  items.flatMap(([item, command], index) => (command ? [move(item, items[index + 1]![0], command)] : [])));

/** The frame `app` opens holds the `beside` regions, and `main` where `open` leads to the `behind` ones. */
export function panelDocument({ behind, beside = {} }: Panel): JsonDocument {
  const regions = [...Object.entries(behind ?? {}), ...Object.entries(beside)];
  const names = regions.flatMap(([, items]) => items.map(([item]) => item));
  const commands = [...(behind ? ["open"] : []), ...regions.flatMap(([, items]) => items.flatMap(([, command]) => command ?? []))];
  const main = behind ? [journey("main", [state("home"), composite("panel", Object.keys(behind))], [move("home", "panel", "open")])] : [];
  return withActor(observable({
    "@context": ["core", "graph", "observability", "operability", "scenario", "entry-binding"].map(edContext), id: "urn:doc:panel", type: "UJGDocument",
    nodes: [
      journey("app", [composite("frame", [...(behind ? ["main"] : []), ...Object.keys(beside)])]),
      ...main,
      ...regions.map(region),
      ...names.filter((name) => Object.hasOwn(collections, name))
        .map((name) => ({ id: collections[name], type: "StateCollection", label: name, memberState: `urn:s:${name}` })),
      ...commands.map((command) => ({ id: `urn:c:${command}`, type: "Command" })),
      { id: "urn:locator:second-row", type: "AccessibleLocator", role: "listitem" },
      { id: "urn:binding:app", type: "EntryBinding", entry: "urn:e:app", bindingValue: "app.home" },
      { id: scenario, type: "Scenario" }, { id: "urn:step:frame", type: "Step", scenario, subject: "urn:s:frame" }
    ]
  }), "urn:j:app");
}

const listed = (...names: readonly string[]) => ({
  complete: true, arrival: { intended: 0, focused: 0 },
  members: names.map((accessibleName) => ({ locator: { role: "listitem", accessibleName, features: exact }, matches: {} }))
});
/** What the page lists: two rows and two stories, and one option, so that a movement into the options has one destination. */
export const panelPage: Page = { "urn:col:rows": listed("one", "two"), "urn:col:stories": listed("a", "b"), "urn:col:options": listed("edit") };

/** Resolves `panel` until nothing is missing, with the commands of `select` chosen, or whatever `options` say. */
export async function resolvePanel(panel: Panel, options: readonly string[] | Readonly<Record<string, unknown>> = {}, answers: Page = panelPage): Promise<readonly Iteration[]> {
  const chosen = Array.isArray(options) ? { select: options.map((command) => ({ command: `urn:c:${command}` })) } : options;
  const document = panelDocument(panel);
  // The acquiring boundary generates materialisations itself and refuses authored ones.
  const nodes = document.nodes.filter((node) => node.type !== "TransitionMaterialization" && node.type !== "ActivationStep");
  const dir = await mkdtemp(join(tmpdir(), "panel-"));
  try {
    const source = join(dir, "panel.jsonld");
    await writeFile(source, JSON.stringify({ ...document, nodes }));
    return await acquire(answers, { resolver: { use: "scenario", options: chosen as Record<string, unknown> } }, { at: { source, scenario } });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
