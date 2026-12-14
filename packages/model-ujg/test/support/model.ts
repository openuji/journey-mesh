// A whole model written by hand: a literal Graph, what a test declares of the other domains, and nothing else.
import type { UjgModel } from "../../src/model/model.js";
import { byId } from "./records.js";

type Origin = "documentId" | "specVersion" | "nodeSources";
type Domains = Omit<UjgModel, Origin | "graph">;

const origin: Pick<UjgModel, Origin> = { documentId: "document", specVersion: "test", nodeSources: {} };
const undeclared: Domains = {
  surface: { personas: byId(), touchpoints: byId(), surfaces: byId() },
  condition: { conditions: byId(), conditionSets: byId(), guards: new Map() },
  scenario: { scenarios: byId(), steps: byId() },
  l10n: { messageMetas: byId(), messages: byId(), locales: byId() },
  observability: {
    observationBindings: byId(), observationEvents: byId(), inputModalityProfiles: byId(), inputModalities: byId(),
    locators: byId(), features: byId(), instanceResolvers: byId(), observableConditions: byId()
  },
  operability: { materializations: byId(), fallbacks: byId(), materializationSteps: byId(), moveKinds: byId() },
  effect: { effects: byId(), effectResources: byId(), transitionEffects: new Map() },
  artifact: { artifacts: byId() },
  entryBinding: { entryBindings: byId() }
};

export function modelWith({ graph, ...declared }: Pick<UjgModel, "graph"> & Readonly<{ [D in keyof Domains]?: Partial<Domains[D]> }>): UjgModel {
  const domains = Object.fromEntries(Object.entries(undeclared).map(([domain, records]) => [domain, { ...records, ...declared[domain as keyof Domains] }]));
  return { ...origin, graph, ...(domains as Domains) };
}
