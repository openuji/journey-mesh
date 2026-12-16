// A page the members of `files-menu.yamlld` are recognized on, and the loop a binding runs over it: resolve, recognize
// what the frontier asks for, integrate, resolve again. Nothing here knows a browser or a host.
import type { JourneyModelCompiler, ModelCompileRequest, PathFrontier, RecognizedMember, RecognizedMembers, RecognizedSelection, ResolvedPath } from "@journey-mesh/plugin";
import { journeyMeshPlugin } from "../../src/plugin.js";

export const filesMenu = new URL("../fixtures/ed/executable/files-menu.yamlld", import.meta.url).pathname;
export const scenario = "urn:scenario:rename";
export const exact = { "accessible-name-exact": "true" };

const named = (role: string, accessibleName: string, matches: Readonly<Record<string, boolean>> = {}): RecognizedMember => ({ locator: { role, accessibleName, features: exact }, matches });
const rename = "urn:locator:rename";

/** The persistent identity that the fixture declares for a file. */
export const fixtureLocator = (file: string): string => `urn:locator:${file}-file`;

/** The files the page lists, `chosen` being the one whose fixture identity the resolution asked to recognize. */
export const files = (names: readonly string[] = ["report", "notes"], chosen = "notes"): RecognizedMembers => ({
  members: names.map((name): RecognizedMember => name === chosen
    ? { locator: { declared: fixtureLocator(name) }, matches: { [fixtureLocator(name)]: true } }
    : named("listitem", name, { [fixtureLocator(chosen)]: false })),
  complete: true
});

/** The options of a file's menu, the first of which holds focus when it opens. */
export const options = (names: readonly string[] = ["Open", "Share", "Rename", "Delete"], arrival: RecognizedMembers["arrival"] = { intended: 0, focused: 0 }): RecognizedMembers => ({
  members: names.map((name) => named("menuitem", name, { [rename]: name === "Rename" })), complete: true, arrival
});

/** Semantic commands for renaming a file (member navigation and EntrySelector resolution remain automatic). */
export const renameSelect = [
  { command: "urn:c:select" },
  { command: "urn:c:open-options" },
  { command: "urn:c:rename" },
  { command: "urn:c:submit" }
] as const;

/** The request for the Scenario to rename the file whose fixture identity is asked for. */
export const requestFor = (file: string): ModelCompileRequest => ({
  resolver: { use: "scenario", options: { members: { "urn:collection:files": fixtureLocator(file) }, select: renameSelect } }
});
export const request = requestFor("notes");
/** The model as a suite configures it: the options of a suite's `model` are what its plugin is created with. */
export const compiler = async (options: Record<string, unknown> = { readingOrder: ["urn:t:option-border"] }): Promise<JourneyModelCompiler> =>
  journeyMeshPlugin.create(await journeyMeshPlugin.parse(options, {} as never), {} as never, { extensions: {} });

export type Iteration = Readonly<{ path: ResolvedPath; representation: unknown }>;

/** What a page answers, by collection and by selector: the members it shows, or the value its object declares for the entry. */
export type Page = Readonly<Record<string, RecognizedMembers | RecognizedSelection>>;
export const page: Page = { "urn:collection:files": files(), "urn:collection:options": options(), "urn:selector:rename": { value: "rename" } };

/** What a frontier asks about: the collection whose members it asks for, or the selector whose entry it asks for. */
export const askedOf = (frontier: PathFrontier): string => "selection" in frontier ? frontier.selection.selector : frontier.recognition.collection;

type Stages = Readonly<{
  representation?: unknown;
  recognized?: (frontier: PathFrontier) => RecognizedMembers | RecognizedSelection;
  /** The document and Scenario resolved, where they are not the files menu's. */
  at?: Readonly<{ source: string; scenario: string }>;
}>;

/** Resolves until nothing is missing, as the host does, and returns every resolution and the representation it was made with. */
export async function acquire(answers: Page = page, asked: ModelCompileRequest = request, stages: Stages = {}): Promise<readonly Iteration[]> {
  const { materialisation } = await compiler();
  const { source, scenario: scenarioId } = stages.at ?? { source: filesMenu, scenario };
  const iterations: Iteration[] = [];
  let { representation } = stages, previous: unknown;
  for (;;) {
    const path = await materialisation!.resolvePath(source, scenarioId, { ...asked, ...(representation === undefined ? {} : { representation }) }, previous);
    iterations.push({ path, representation });
    if (!path.frontier) return iterations;
    const recognized = stages.recognized?.(path.frontier) ?? answers[askedOf(path.frontier)]!;
    ({ representation } = await materialisation!.integrate(source, path.frontier, recognized, representation));
    previous = path.history;
  }
}
