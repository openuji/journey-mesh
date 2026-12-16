// The staged information a resolution of `rename-files.yamlld` is given: each stage adds what the frontier before it asked
// for, and nothing else, as the binding that integrates an acquisition would. Nothing here knows a browser.
import type { ConcreteMember, ConcreteScope } from "../../src/graph/position.js";
import { loadUjgDocumentGraph } from "../../src/imports.js";
import type { RepresentationInput } from "../../src/representation.js";
import { buildUjgModel } from "../../src/versions/ed/build.js";
import { borders } from "./concrete.js";
import { renameSelect } from "./files-page.js";
import { scenarioResolution } from "./resolution.js";

export const renameFiles = new URL("../fixtures/ed/semantics/rename-files.yamlld", import.meta.url);
export const model = buildUjgModel(await loadUjgDocumentGraph(renameFiles));
export const members = { "urn:collection:files": "urn:locator:notes-file" };

export const filesScope: ConcreteScope = [{ journey: "urn:j:app" }, { journey: "urn:j:files", via: "urn:s:frame" }];
export const optionsScope = (file: string): ConcreteScope => [filesScope[0]!, { ...filesScope[1]!, member: { collection: "urn:collection:files", key: file } }, { journey: "urn:j:file", via: "urn:s:row" }, { journey: "urn:j:options", via: "urn:s:menu" }];
export const file = (key: string): ConcreteMember => ({ collection: "urn:collection:files", scope: filesScope, key });
export const option = (of: string, key: string): ConcreteMember => ({ collection: "urn:collection:options", scope: optionsScope(of), key });
export const optionKeys = ["Open", "Share", "Rename", "Delete"];

/** What each file's recognition says: only `notes` has the persistent identity the fixture asks for. */
const filesRecognized = (names: readonly string[], complete = true) => ({
  collection: "urn:collection:files", scope: filesScope, complete,
  members: names.map((key) => ({ key, matches: { "urn:locator:notes-file": key === "notes" } }))
});
const optionsRecognized = (of: string, complete = true) => ({
  collection: "urn:collection:options", scope: optionsScope(of), complete,
  members: optionKeys.map((key) => ({ key, matches: { "urn:locator:rename": key === "Rename" } }))
});

/** The members of the list, once its entering movement is known. */
export const withFiles = (names: readonly string[] = ["report", "notes"], complete = true): RepresentationInput => ({
  structure: { movements: [{ source: { scope: filesScope, vertex: "urn:s:list" }, transition: "urn:t:select", destinations: names.map(file) }] },
  recognition: [filesRecognized(names, complete)]
});

/** The menu of `of`, once it opened: its members in reading order, and the one that holds focus. */
export const withMenu = (base: RepresentationInput, of = "notes", focused = "Open"): RepresentationInput => ({
  structure: {
    ...base.structure,
    arrivals: [...base.structure?.arrivals ?? [], { entry: "urn:e:options", scope: optionsScope(of), members: [option(of, focused)] }],
    movements: [...base.structure?.movements ?? [], ...borders("urn:s:option", optionKeys.map((key) => option(of, key)), "urn:t:option-border")]
  },
  recognition: [...base.recognition ?? [], optionsRecognized(of)]
});

/** The entry the Rename option's selector selects. */
export const withSelection = (base: RepresentationInput, of = "notes", entry = "urn:e:rename-a"): RepresentationInput => ({
  ...base,
  structure: { ...base.structure, selections: [{ source: { scope: optionsScope(of), vertex: "urn:s:option", member: "Rename" }, selector: "urn:selector:rename", entries: [entry] }] }
});

/** The Scenario resolver and replay over `representation`, for the files `selected` asks for. */
export const resolveRename = (
  representation: RepresentationInput = {},
  selected: typeof members | undefined = members,
  select: readonly Readonly<Record<string, unknown>>[] | undefined = renameSelect
) => scenarioResolution(model, representation, { ...(selected ? { members: selected } : {}), ...(select ? { select } : {}) });
