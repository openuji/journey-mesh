// A UJG model extension for the executable fixtures of journey-model-ujg. Its resolvers decide in code which legal path
// to propose, by edge id, as a custom resolver may (D15); replay still checks every move. `category-form` has two
// named policies, each changing the path: `submit` (always, never) and `revisit` (none, header: open the category
// again from the retained Header after the form). `account-confirmation` has one, `leave`: how it leaves the
// Confirmation that Settings invokes. `account-notifications` has one, `leave`: how it goes on after Notifications
// advances while Settings is open. `account-preferences` has two, `start` and `finish`: which of the independent Settings
// and Preferences invocations opens first, and which completes first. `open-category` has none. The two resolvers whose
// invocations run beside other Journeys also ask to observe every State that stays current after a movement.
import { defineModelExtensionPlugin, noOptions } from "@journey-mesh/plugin";
import {
  candidateRef, journeyPath, observableLeaves, ujgModelExtension, type Configuration, type OpenRef, type ProposedStep, type ResolveInput, type Resolver, type ResolverPolicies,
  type SessionKey, type UjgModelExtension
} from "../../../model-ujg/src/extension.js";
import { stayRef } from "../../../model-ujg/test/support/resolvers.js";

type Opening = OpenRef & Readonly<{ session: SessionKey }>;

const website: Opening = { entry: "urn:entry:website", session: { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" } };
const page: Opening = { entry: "urn:entry:page", session: { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:web" } };

/** What a resolver asks to observe where `configuration` is stable. */
type Observations = (session: SessionKey, configuration: Configuration) => readonly ProposedStep[];

const nothing: Observations = () => [];

/** Every current State, by Journey path: what stays beside a movement is verified only where a resolver asks for it. */
const everyStay: Observations = (session, configuration) => [...observableLeaves(configuration)]
  .sort((left, right) => journeyPath(configuration, left.id).localeCompare(journeyPath(configuration, right.id)))
  .map((leaf) => ({ observe: stayRef(session, leaf) }));

/** Opens `open`, then takes each edge as the one current candidate with that edge. */
const following = (name: string, open: Opening, edges: readonly string[], observations: Observations = nothing) => ({ kernel }: ResolveInput) => {
  let configuration = kernel.open(open);
  const steps: ProposedStep[] = [{ open }];
  // Nothing is observed between an exit and the continuation it requires.
  const observe = () => {
    if (kernel.completionBlocker(configuration)?.kind !== "required") steps.push(...observations(open.session, configuration));
  };
  observe();
  for (const edge of edges) {
    const offered = kernel.candidates(configuration).filter((candidate) => candidate.edge === edge);
    if (offered.length !== 1) throw new Error(`${name}: ${edge} is offered ${offered.length} times`);
    steps.push({ move: candidateRef(offered[0]), session: open.session });
    configuration = kernel.apply(configuration, offered[0]);
    observe();
  }
  return [{ name, steps }];
};

const account: Opening = { entry: "urn:entry:signed-in", session: { personaId: "urn:persona:member", touchpointId: "urn:touchpoint:web" } };

/** The edges each policy of each slot adds, after the edges every path takes. */
type Slots = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
type Slotted = Readonly<{ name: string; open: Opening; edges: readonly string[]; slots: Slots; observations?: Observations }>;

function slotted(definition: Slotted, policies: ResolverPolicies): Resolver {
  const { name, open, edges, slots, observations } = definition;
  const path = [...edges, ...Object.keys(slots).flatMap((slot) => slots[slot][policies[slot]])];
  return Object.freeze({
    name, policies, resolve: following(name, open, path, observations),
    bind(selection: ResolverPolicies) {
      for (const [slot, value] of Object.entries(selection)) {
        if (!Object.hasOwn(slots, slot)) throw new Error(`${name} has no policy ${slot}; its policies are ${Object.keys(slots).join(", ")}`);
        if (!Object.hasOwn(slots[slot], value)) throw new Error(`${name} has no ${slot} policy ${value}; it supports ${Object.keys(slots[slot]).join(", ")}`);
      }
      return slotted(definition, { ...policies, ...selection });
    }
  });
}

const categoryForm: Slotted = {
  name: "category-form", open: website, edges: ["urn:ct:open-category"],
  slots: { submit: { always: ["urn:t:submit"], never: [] }, revisit: { none: [], header: ["urn:ct:open-category"] } }
};

const accountNotifications: Slotted = {
  name: "account-notifications", open: { ...account, entry: "urn:entry:application" }, edges: ["urn:inv:settings", "urn:t:read"], observations: everyStay,
  slots: { leave: { return: ["urn:t:close"], exit: ["urn:t:clear", "urn:t:close", "urn:t:all-clear"], cancel: ["urn:t:clear", "urn:out:sign-out"] } }
};

const accountPreferences: Slotted = {
  name: "account-preferences", open: { ...account, entry: "urn:entry:application" }, edges: [], observations: everyStay,
  slots: {
    start: { settings: ["urn:inv:settings", "urn:inv:preferences"], preferences: ["urn:inv:preferences", "urn:inv:settings"] },
    nested: { none: [], confirm: ["urn:inv:confirm", "urn:t:keep"] },
    finish: { settings: ["urn:t:close", "urn:t:save"], preferences: ["urn:t:save", "urn:t:close"] }
  }
};

const accountConfirmation: Slotted = {
  name: "account-confirmation", open: account, edges: ["urn:inv:settings", "urn:inv:confirm"],
  slots: { leave: { keep: ["urn:t:keep", "urn:t:cancel"], "sign-out": ["urn:out:sign-out-all", "urn:t:help"] } }
};

export const journeyMeshPlugin = defineModelExtensionPlugin<void, UjgModelExtension>({
  kind: "model-extension",
  extensionContract: ujgModelExtension,
  parse: noOptions,
  create: () => ({
    resolvers: {
      "category-form": slotted(categoryForm, { submit: "always", revisit: "none" }),
      "account-confirmation": slotted(accountConfirmation, { leave: "keep" }),
      "account-notifications": slotted(accountNotifications, { leave: "return" }),
      "account-preferences": slotted(accountPreferences, { start: "settings", nested: "none", finish: "settings" }),
      "open-category": Object.freeze({ name: "open-category", resolve: following("open-category", page, ["urn:ct:open-category"]) })
    }
  })
});
