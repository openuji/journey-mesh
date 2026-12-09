// A UJG model extension for the executable fixtures of journey-model-ujg. Its resolvers decide in code which legal path
// to propose, by edge id, as a custom resolver may (D15); replay still checks every move. `category-form` has two
// named policies, each changing the path: `submit` (always, never) and `revisit` (none, header: open the category
// again from the retained Header after the form). `open-category` has none.
import { defineModelExtensionPlugin, noOptions } from "@openuji/journey-plugin";
import {
  candidateRef, ujgModelExtension, type OpenRef, type ProposedStep, type ResolveInput, type Resolver, type ResolverPolicies, type SessionKey, type UjgModelExtension
} from "../../../journey-model-ujg/src/extension.js";

type Opening = OpenRef & Readonly<{ session: SessionKey }>;

const website: Opening = { entry: "urn:entry:website", session: { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" } };
const page: Opening = { entry: "urn:entry:page", session: { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:web" } };

/** Opens `open`, then takes each edge as the one current candidate with that edge. */
const following = (name: string, open: Opening, edges: readonly string[]) => ({ kernel }: ResolveInput) => {
  let configuration = kernel.open(open);
  const steps: ProposedStep[] = [{ open }];
  for (const edge of edges) {
    const offered = kernel.candidates(configuration).filter((candidate) => candidate.edge === edge);
    if (offered.length !== 1) throw new Error(`${name}: ${edge} is offered ${offered.length} times`);
    steps.push({ move: candidateRef(offered[0]), session: open.session });
    configuration = kernel.apply(configuration, offered[0]);
  }
  return [{ name, steps }];
};

const slots: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  submit: { always: ["urn:t:submit"], never: [] },
  revisit: { none: [], header: ["urn:ct:open-category"] }
};

function categoryForm(policies: ResolverPolicies): Resolver {
  const edges = ["urn:ct:open-category", ...slots.submit[policies.submit], ...slots.revisit[policies.revisit]];
  return Object.freeze({
    name: "category-form", policies, resolve: following("category-form", website, edges),
    bind(selection: ResolverPolicies) {
      for (const [slot, value] of Object.entries(selection)) {
        if (!Object.hasOwn(slots, slot)) throw new Error(`category-form has no policy ${slot}; its policies are ${Object.keys(slots).join(", ")}`);
        if (!Object.hasOwn(slots[slot], value)) throw new Error(`category-form has no ${slot} policy ${value}; it supports ${Object.keys(slots[slot]).join(", ")}`);
      }
      return categoryForm({ ...policies, ...selection });
    }
  });
}

export const journeyMeshPlugin = defineModelExtensionPlugin<void, UjgModelExtension>({
  kind: "model-extension",
  extensionContract: ujgModelExtension,
  parse: noOptions,
  create: () => ({
    resolvers: {
      "category-form": categoryForm({ submit: "always", revisit: "none" }),
      "open-category": Object.freeze({ name: "open-category", resolve: following("open-category", page, ["urn:ct:open-category"]) })
    }
  })
});
