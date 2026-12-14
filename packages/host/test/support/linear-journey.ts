/**
 * A UJG document for one path through `states`, each left by the Command after it. It declares no way of performing any
 * of them, and the Commands name no input modality.
 */
export type Observed = Readonly<{ role: string; name: string }>;

const context = (module: string) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`;
export const iri = (kind: string, { name }: Observed) => `urn:${kind}:${name.toLowerCase().replaceAll(" ", "-")}`;

function observed(node: string, event: string, { role, name }: Observed) {
  return [
    { id: `${node}:surface`, type: "Surface", graphNode: node },
    { id: `${node}:binding`, type: "ObservationBinding", observeSurface: `${node}:surface`, observationEvent: event, expectedMatchCount: 1, locators: [`${node}:locator`] },
    { id: `${node}:locator`, type: "AccessibleLocator", role, accessibleName: `${node}:name` },
    { id: `${node}:name`, type: "MessageMeta", defaultLocale: "urn:locale:en" },
    { id: `${node}:name:en`, type: "Message", messageMeta: `${node}:name`, locale: "urn:locale:en", messageValue: name }
  ];
}

export function linearJourney(states: readonly Observed[], commands: readonly Observed[]) {
  const ids = states.map((state) => iri("state", state));
  return {
    "@context": ["core", "graph", "surface", "observability", "l10n", "entry-binding", "scenario", "operability"].map(context),
    id: "urn:document:linear", type: "UJGDocument",
    nodes: [
      {
        id: "urn:journey:app", type: "Journey", label: "App", defaultEntry: "urn:entry:app", entries: [{ id: "urn:entry:app", type: "JourneyEntry", state: "urn:state:app" }],
        states: [{ id: "urn:state:app", type: "CompositeState", label: "App", subjourneys: ["urn:journey:linear"] }], transitions: []
      },
      {
        id: "urn:journey:linear", type: "Journey", label: "Linear", defaultEntry: "urn:entry:linear", entries: [{ id: "urn:entry:linear", type: "JourneyEntry", state: ids[0] }],
        states: states.map((state, index) => ({ id: ids[index], type: "State", label: state.name })),
        transitions: commands.map((command, index) => ({ id: iri("transition", command), type: "Transition", label: command.name, from: ids[index], to: ids[index + 1], command: iri("command", command) }))
      },
      ...commands.map((command) => ({ id: iri("command", command), type: "Command", label: command.name })),
      { id: "urn:scenario:linear", type: "Scenario" }, { id: "urn:step:last", type: "Step", scenario: "urn:scenario:linear", subject: "urn:state:app" },
      { id: "urn:touchpoint:web", type: "Touchpoint", journeys: ["urn:journey:app"] }, { id: "urn:persona:visitor", type: "Persona", touchpoints: ["urn:touchpoint:web"] },
      { id: "urn:entry:app:binding", type: "EntryBinding", entry: "urn:entry:app", bindingValue: "start" },
      { id: "urn:observation-event:presence", type: "ObservationEvent" }, { id: "urn:observation-event:activate", type: "ObservationEvent" }, { id: "urn:locale:en", type: "Locale", localeCode: "en" },
      ...states.flatMap((state) => observed(iri("state", state), "urn:observation-event:presence", state)),
      ...commands.flatMap((command) => observed(iri("command", command), "urn:observation-event:activate", command))
    ]
  };
}
