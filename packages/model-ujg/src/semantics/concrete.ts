// Handwritten preparation facts. The Graph owns declarations, the fixture owns intended relations,
// and recognized Surfaces identify their scoped endpoints. Physical attempts are not an input.
import type { ScopedAddress as Address } from "@journey-mesh/execution-model";
import { createHash } from "node:crypto";
import { canonicalNode, snapshot, unsupported } from "../document.js";
import { collectionOf, localEdgesAt } from "../model/local-edges.js";
import type { Id, UjgModel } from "../model/model.js";
import { assignmentFor } from "./assignment.js";
import { openConfiguration, type OpenRef, type OpenPosition } from "./scope.js";
import type { Movement, Situation } from "./movement.js";
import type { Candidate } from "./candidates.js";
import { activeJourneys, type Configuration, type JourneyOccurrence } from "./configuration.js";

export type { Address };
type Row = readonly [surface: Id, key: string];
type Region = Readonly<{ id: string; owner?: Address; recognized: readonly Row[] }>;
type Relation = Readonly<{ edge: Id; direction?: Candidate["direction"]; from: string; to: readonly string[] }>;
type Group = Readonly<{ scope: string; surface: Id; collection: Id; keys: readonly string[]; entry?: string; relations: readonly Relation[] }>;
export type Layout = Readonly<{ revision: string; regions: readonly Region[]; groups: readonly Group[] }>;

export type Endpoints = Readonly<{ revision: string; arrival: string; from: Address; to?: Address; relatedStay?: string }>;
const authority = Symbol("concrete binding");
type Stays = Readonly<Record<string, Address>>;
type Bound = Readonly<{ [authority]: Binding; stays: Stays }>;
export type InstanceBindings = Bound | Readonly<{ [authority]?: undefined; stays?: undefined }>;

export const bindingOf = (configuration: Configuration) => configuration[authority];
export function staysOf(configuration: Configuration): Stays {
  if (!configuration.stays) throw new Error("Missing concrete stay bindings");
  return configuration.stays;
}

export const sameAddress = (a?: Address, b?: Address) => a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((part, i) => part === b[i]));
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const address = (group: Group, key: string): Address => Object.freeze([group.scope, group.surface, key]);
const regionFor = (layout: Layout, scope: string) => layout.regions.find(region => region.id === scope);
const recognized = (layout: Layout, [scope, surface, key]: Address) =>
  regionFor(layout, scope)?.recognized.some(row => row[0] === surface && row[1] === key);

function validateGroup(model: UjgModel, layout: Layout, group: Group) {
  const collection = model.stateCollections.get(group.collection);
  if (!collection || model.surfaces.get(group.surface)?.graphNode !== collection.member || !regionFor(layout, group.scope))
    throw new Error(`Invalid collection scope or Surface for ${group.collection}`);
  if (!unique(group.keys) || (group.entry !== undefined && !group.keys.includes(group.entry))) throw new Error("Invalid member keys or arrival selection");
  group.relations.forEach(({ edge, direction, from, to }) => {
    const source = { vertex: collection.member, journey: model.vertices.get(collection.member)!.journey! };
    const edges = localEdgesAt(model, source, model.transitions.get(edge)?.fromExit);
    if (!edges.some(e => e.collection === collection.id && e.declaration.id === edge && e.direction === direction))
      throw new Error(`${collection.id} does not own ${edge} in the stated direction`);
    const endpoints = [from, ...to];
    if (!unique(endpoints) || !endpoints.every(key => group.keys.includes(key))) throw new Error(`Invalid endpoints for ${edge}`);
  });
  if (!unique(group.relations.map(r => JSON.stringify([r.edge, r.direction, r.from])))) throw new Error("Ambiguous member relation");
}

function validate(model: UjgModel, layout: Layout) {
  if (!unique(layout.regions.map(r => r.id)) || !unique(layout.groups.map(g => JSON.stringify([g.scope, g.collection])))) throw new Error("Duplicate concrete scope or collection");
  for (const region of layout.regions) {
    if (!unique(region.recognized.map(r => JSON.stringify(r))) || !region.recognized.every(([s]) => model.surfaces.has(s))) throw new Error(`Invalid recognized rows in ${region.id}`);
    const path = new Set([region.id]);
    for (let owner = region.owner; owner; owner = regionFor(layout, owner[0])?.owner) {
      if (path.has(owner[0]) || !regionFor(layout, owner[0]) || !model.surfaces.has(owner[1])) throw new Error(`Invalid owner of scope ${region.id}`);
      path.add(owner[0]);
    }
  }
  for (const group of layout.groups) validateGroup(model, layout, group);
}

type Destination = Readonly<{ to?: Address; reason?: string }>;
const unresolved = (detail: string) => ({ reason: `Unresolved concrete ${detail}` });
const affectedJourney = (candidate: Candidate) => candidate.targetJourney ?? candidate.source;
const ownerStay = (stay: JourneyOccurrence) => stay.invokedFrom?.source ?? stay.parentScope ?? "";

class Binding {
  constructor(readonly model: UjgModel, readonly layout: Layout, readonly root: string, readonly arrival: string) {}

  entry(vertex: Id, owner: Address | undefined): Destination {
    const regions = this.layout.regions.filter(r => owner ? sameAddress(r.owner, owner) : r.id === this.root);
    const collection = collectionOf(this.model, vertex);
    const choices = regions.flatMap((region): Address[] => {
      if (collection) {
        const group = this.layout.groups.find(g => g.scope === region.id && g.collection === collection.id);
        return group?.entry === undefined ? [] : [address(group, group.entry)];
      }
      return region.recognized.filter(([s]) => this.model.surfaces.get(s)!.graphNode === vertex).map(([s, k]) => Object.freeze([region.id, s, k]));
    });
    return choices.length === 1 ? { to: choices[0] } : unresolved(`entry for ${vertex} under ${JSON.stringify(owner ?? this.root)}`);
  }

  private members(candidate: Candidate, from: Address): Destination[] {
    const group = this.layout.groups.find(g => g.collection === candidate.collection && g.scope === from[0] && g.surface === from[1]);
    const relation = group?.relations.find(r => r.edge === candidate.edge && r.direction === candidate.direction && r.from === from[2]);
    if (!group || !relation || (!relation.to.length && candidate.required)) return [unresolved(`member relation for ${candidate.edge}`)];
    return relation.to.map(key => ({ to: address(group, key) }));
  }

  private destinations(configuration: Configuration, candidate: Candidate, from: Address): Destination[] {
    if (candidate.collection) return this.members(candidate, from);
    const target = candidate.target;
    if (!target || this.model.vertices.get(target)?.kind === "exit") return [{}];
    const stays = staysOf(configuration);
    const affected = configuration.journeys.get(affectedJourney(candidate))!;
    if (candidate.rule === "invocation") return [this.entry(target, from)];
    if (candidate.rule === "entry-transition") return [this.entry(target, undefined)];
    if (target === affected.vertex) return [{ to: stays[affected.vertexOccurrence] }];
    return [this.entry(target, stays[ownerStay(affected)])];
  }

  /** Read identity from the live source and affected occurrence on both discovery and authorization. */
  private origin(configuration: Configuration, candidate: Candidate) {
    const from = staysOf(configuration)[candidate.sourceVertex];
    const related = configuration.journeys.get(candidate.targetJourney ?? candidate.child ?? "");
    return { revision: this.layout.revision, arrival: this.arrival, from, relatedStay: related?.vertexOccurrence };
  }

  offers(configuration: Configuration, candidate: Candidate): Candidate[] {
    const origin = this.origin(configuration, candidate);
    return this.destinations(configuration, candidate, origin.from).map(({ to, reason }) => {
      const concrete = Object.freeze({ ...origin, to });
      const missing = to && !recognized(this.layout, to) ? `Unrecognized destination ${JSON.stringify(to)}` : reason;
      return { ...candidate, concrete, ...(missing && { supported: false, reason: missing }) };
    });
  }

  /** Check a rule's claim directly against the live stay and expected destinations. */
  permits(before: Configuration, candidate: Candidate, movement: Movement) {
    if (candidate.collection && movement.kind !== "enter") return false;
    if ("entry" in movement && (candidate.toEntry !== movement.entry || candidate.target !== this.model.entries.get(movement.entry!)?.state)) return false;
    const claim = candidate.concrete, origin = this.origin(before, candidate);
    if (!claim || claim.revision !== origin.revision || claim.arrival !== origin.arrival || claim.relatedStay !== origin.relatedStay || !sameAddress(claim.from, origin.from)) return false;
    return this.destinations(before, candidate, origin.from).some(d => sameAddress(claim.to, d.to) && (!d.reason || !candidate.supported));
  }

  apply(situation: Situation, movement: Movement, after: Configuration) {
    return verifyBindings(situation, movement, this.bind(after, staysOf(situation.before), situation.candidate));
  }

  bind(after: Configuration, previous: Stays, candidate?: Candidate): Configuration & Bound {
    const stays: Record<string, Address> = {};
    for (const stay of activeJourneys(after)) {
      const id = stay.vertexOccurrence;
      const selected = candidate && stay.id === affectedJourney(candidate) ? candidate.concrete?.to : undefined;
      const place = previous[id] ?? selected ?? this.entry(stay.vertex, stays[ownerStay(stay)]).to;
      if (!place || !recognized(this.layout, place)) {
        if (previous[id] || selected) throw new Error(`Unrecognized address for bound stay ${id}`);
        unsupported(`Cannot bind ${stay.vertex} at ${id} in ${this.layout.revision}`);
      }
      if (this.model.surfaces.get(place[1])?.graphNode !== stay.vertex) throw new Error(`Concrete address does not belong to ${stay.vertex}`);
      stays[id] = place;
    }
    return Object.freeze({ ...after, [authority]: this, stays: Object.freeze(stays) });
  }
}

const fingerprint = (value: unknown) => createHash("sha256").update(canonicalNode(value)).digest("hex");

/** Pin the Graph and layout once. Each logical open is reproducible from its position and assigned session. */
export function realize(model: UjgModel, input: Layout, root: string) {
  const layout = snapshot(input);
  validate(model, layout);
  const region = regionFor(layout, root);
  if (!region || region.owner) throw new Error(`Invalid root region ${root}`);
  const graph = Object.fromEntries(Object.entries(model).map(([k, v]) => [k, v instanceof Map ? Object.fromEntries(v) : v]));
  const pin = fingerprint([graph, layout, root]);
  return ({ entry, select }: OpenRef, { proposalIndex, openIndex }: OpenPosition = { proposalIndex: 0, openIndex: 0 }) => {
    const configuration = openConfiguration(model, { entry, select });
    const session = assignmentFor(model, configuration, [...configuration.journeys.keys()], entry);
    const arrival = fingerprint([pin, proposalIndex, openIndex, session, entry, select ?? {}]);
    return Object.freeze(new Binding(model, layout, root, arrival)).bind(configuration, {});
  };
}

/** The active stay directly selected or entered by the offer, including an independently activated root. */
export function isDestination(before: Configuration, movement: Movement, stay: JourneyOccurrence) {
  if (movement.kind === "suspend" || movement.kind === "depart")
    return !before.journeys.has(stay.id) && !stay.parentScope && stay.entry === movement.entry;
  if (stay.id !== movement.occurrence || movement.kind === "exit") return false;
  const previous = before.journeys.get(stay.id)!;
  const retain = movement.kind === "select" && previous.vertex === movement.vertex;
  return stay.vertex === movement.vertex && retain === (previous.vertexOccurrence === stay.vertexOccurrence);
}

/** Check the resulting stay domain, retained identities, and placement against the authorized offer and owning scopes. */
export function verifyBindings({ before, candidate }: Situation, movement: Movement, after: Configuration): Configuration {
  const prior = staysOf(before), current = staysOf(after), binding = bindingOf(before)!;
  const active = activeJourneys(after);
  if (bindingOf(after) !== binding || active.length !== Object.keys(current).length) throw new Error("Incorrect concrete binding domain");
  const destination = candidate.concrete?.to;
  if (destination && !active.some(stay => isDestination(before, movement, stay) && sameAddress(current[stay.vertexOccurrence], destination)))
    throw new Error("Movement did not reach its concrete destination");
  for (const stay of active) {
    const id = stay.vertexOccurrence;
    const expected = prior[id] ?? (isDestination(before, movement, stay) ? destination : binding.entry(stay.vertex, current[ownerStay(stay)]).to);
    if (!expected || !sameAddress(expected, current[id])) throw new Error(`Incorrect concrete binding of ${stay.vertex} at ${id}`);
  }
  return after;
}
