// A folder lists files, and a selected file is moved away: the user is back at the list, which no longer holds it. Moving
// it in place and going back stays in the same Journey occurrence, at a new stay of the list. Moving it out reaches an
// exit of the listing and the folder is entered again, so the listing is a subsequent Journey occurrence. Which files
// there are is concrete information only. The document declares what is observed and no way of performing anything.
import type { RecognizedMembers } from "@journey-mesh/plugin";

import { edContext } from "../ed-fixtures.js";

export const collection = "urn:collection:files";
export const inPlace = "urn:scenario:in-place";
export const movedOut = "urn:scenario:moved-out";
const report = "urn:locator:report";
const exact = { "accessible-name-exact": "true" };

/** What the page lists, a file named `Report.pdf` being the one the condition of the move asks for. */
export const listed = (...names: readonly string[]): RecognizedMembers => ({
  complete: true,
  members: names.map((accessibleName) => ({ locator: { role: "listitem", accessibleName, features: exact }, matches: { [report]: accessibleName === "Report.pdf" } }))
});

/** Ordered selections: the same file list is selected from before and after the first file is moved. */
export const inPlaceSelect = ["select", "move-in-place", "back", "select", "move-in-place"].map((name) => ({ command: `urn:c:${name}` }));
export const movedOutSelect = [["select", "report"], ["move", "report"], ["select", "next"]].map(([name, step]) => ({ command: `urn:c:${name}`, step: `urn:step:${step}` }));

const named = (node: string, name: string) => [
  { id: `${node}:name`, type: "MessageMeta", defaultLocale: "urn:locale:en" },
  { id: `${node}:name:en`, type: "Message", messageMeta: `${node}:name`, locale: "urn:locale:en", messageValue: name }
];
const observed = (node: string, event: string, role: string, name: string) => [
  { id: `${node}:surface`, type: "Surface", graphNode: node },
  { id: `${node}:binding`, type: "ObservationBinding", observeSurface: `${node}:surface`, observationEvent: event, expectedMatchCount: 1, locators: [`${node}:locator`] },
  { id: `${node}:locator`, type: "AccessibleLocator", role, accessibleName: `${node}:name` },
  ...named(node, name)
];

const state = (name: string) => ({ id: `urn:s:${name}`, type: "State" });
const move = (name: string, label: string, from: string, to: string) => ({ id: `urn:t:${name}`, type: "Transition", label, from: `urn:s:${from}`, to, command: `urn:c:${name}` });
const commands = [["select", "Select"], ["move", "Move"], ["move-in-place", "Move in place"], ["back", "Back"]] as const;

export const movedFile = () => ({
  "@context": ["core", "graph", "surface", "observability", "l10n", "entry-binding", "scenario", "operability"].map(edContext),
  id: "urn:moved-file", type: "UJGDocument",
  nodes: [
    {
      id: "urn:j:app", type: "Journey", label: "App", defaultEntry: "urn:e:app", entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:folder" }],
      states: [{ id: "urn:s:folder", type: "CompositeState", label: "Folder", subjourneys: ["urn:j:files"] }],
      transitions: [{ id: "urn:t:return", type: "Transition", label: "Return", from: "urn:s:folder", fromExit: "urn:x:moved", to: "urn:s:folder" }]
    },
    {
      id: "urn:j:files", type: "Journey", label: "Files", defaultEntry: "urn:e:files", entries: [{ id: "urn:e:files", type: "JourneyEntry", state: "urn:s:list" }],
      states: [state("list"), state("file"), state("moved")], exits: [{ id: "urn:x:moved", type: "JourneyExit" }],
      transitions: [
        move("select", "Select", "list", "urn:s:file"), move("move", "Move", "file", "urn:x:moved"),
        move("move-in-place", "Move in place", "file", "urn:s:moved"), move("back", "Back", "moved", "urn:s:list")
      ]
    },
    { id: collection, type: "StateCollection", label: "Files", memberState: "urn:s:file" },
    ...commands.map(([name, label]) => ({ id: `urn:c:${name}`, type: "Command", label })),
    { id: "urn:locale:en", type: "Locale", localeCode: "en" },
    { id: "urn:observation-event:presence", type: "ObservationEvent" }, { id: "urn:observation-event:activate", type: "ObservationEvent" },
    ...["list", "file", "moved"].flatMap((name) => observed(`urn:s:${name}`, "urn:observation-event:presence", "region", name)),
    ...commands.flatMap(([name, label]) => observed(`urn:c:${name}`, "urn:observation-event:activate", "button", label)),
    { id: report, type: "AccessibleLocator", role: "listitem", accessibleName: `${report}:name` }, ...named(report, "Report.pdf"),
    { id: "urn:condition:report", type: "ObservableCondition", collection, locators: [report] },
    { id: inPlace, type: "Scenario" }, { id: "urn:step:in-place", type: "Step", scenario: inPlace, subject: "urn:s:folder" },
    { id: movedOut, type: "Scenario" },
    { id: "urn:step:report", type: "Step", scenario: movedOut, subject: "urn:s:folder", conditions: ["urn:condition:report"] },
    { id: "urn:step:next", type: "Step", scenario: movedOut, subject: "urn:s:folder", previous: "urn:step:report" },
    { id: "urn:touchpoint:web", type: "Touchpoint", journeys: ["urn:j:app"] }, { id: "urn:persona:visitor", type: "Persona", touchpoints: ["urn:touchpoint:web"] },
    { id: "urn:binding:app", type: "EntryBinding", entry: "urn:e:app", bindingValue: "start" }
  ]
});
