// Addresses of authored vertices and resolved stays within their containing Journeys and members.
import type { Id } from "../modules/core.js";
import { ancestry, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";

export type MemberKey = Readonly<{ collection: Id; key: string }>;
export type ScopePart = Readonly<{ journey: Id; via?: Id; member?: MemberKey }>;
export type ConcreteScope = readonly ScopePart[];
export type ConcreteMember = MemberKey & Readonly<{ scope: ConcreteScope }>;
export type ConcretePosition = Readonly<{ scope: ConcreteScope; vertex: Id; member?: string }>;

/** An allocated stay at a scoped position, including ordinary vertices nested inside members. Frozen: every candidate of the stay shares it. */
export type ScopedStay = ConcretePosition & Readonly<{ vertexOccurrence: OccurrenceId }>;

export const scopeKey = (scope: ConcreteScope): string => JSON.stringify(scope.map(({ journey, via, member }) => [journey, via ?? null, member?.collection ?? null, member?.key ?? null]));
export const memberKey = (member: ConcreteMember | undefined): string => member === undefined ? "" : JSON.stringify([member.collection, scopeKey(member.scope), member.key]);
/** The same member of one collection; where it lies is for its scope to say. */
export const sameKey = (left: MemberKey | undefined, right: MemberKey | undefined): boolean => left?.collection === right?.collection && left?.key === right?.key;
export const sameScope = (left: ConcreteScope, right: ConcreteScope): boolean =>
  left.length === right.length && left.every((part, index) => part.journey === right[index]!.journey && part.via === right[index]!.via && sameKey(part.member, right[index]!.member));
export const sameMember = (left: ConcreteMember | undefined, right: ConcreteMember | undefined): boolean => sameKey(left, right) && sameScope(left?.scope ?? [], right?.scope ?? []);
export const positionKey = (position: ConcretePosition): string => JSON.stringify([scopeKey(position.scope), position.vertex, position.member ?? null]);

/** What a stay or a containing path keeps of a member: its scope is the path itself. */
export const keyOf = ({ collection, key }: MemberKey): MemberKey => Object.freeze({ collection, key });

function scopePart(journey: Id, via?: Id, member?: MemberKey): ScopePart {
  return Object.freeze({ journey, ...(via === undefined ? {} : { via }), ...(member && { member: keyOf(member) }) });
}

/** The member's containing path as seen by its children. */
export function memberScope(member: ConcreteMember): ConcreteScope {
  const part = member.scope.at(-1)!;
  return [...member.scope.slice(0, -1), scopePart(part.journey, part.via, member)];
}

/**
 * The members whose nested Journeys a scope lies in, outermost first, each as the address of the member itself. Only the
 * parts from `since` on count: what lies before an invoked Journey is not what it lies in.
 */
export const enclosingMembers = (scope: ConcreteScope, since = 0): readonly ConcreteMember[] =>
  scope.flatMap(({ member }, index) => member && index >= since ? [{ ...member, scope: scope.slice(0, index + 1).map((part, at) => at === index ? scopePart(part.journey, part.via) : part) }] : []);

export function scopeOf(configuration: Configuration, occurrence: JourneyOccurrence): ConcreteScope {
  return Object.freeze([...ancestry(configuration, occurrence.id)].reverse().map((item) => scopePart(item.journey,
    item.invokedFrom?.edge ?? configuration.composites.get(item.parentScope ?? "")?.composite,
    item.id === occurrence.id ? undefined : item.member)));
}

export const positionOf = (configuration: Configuration, source: JourneyOccurrence): ConcretePosition =>
  ({ scope: scopeOf(configuration, source), vertex: source.vertex, ...(source.member && { member: source.member.key }) });

/** The full address of the member a stay is at. */
export const memberAt = (configuration: Configuration, source: JourneyOccurrence): ConcreteMember | undefined =>
  source.member && { ...source.member, scope: scopeOf(configuration, source) };

export const stayOf = (configuration: Configuration, source: JourneyOccurrence): ScopedStay =>
  Object.freeze({ ...positionOf(configuration, source), vertexOccurrence: source.vertexOccurrence });
