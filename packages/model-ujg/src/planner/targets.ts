// What targets an established member: its locator, as it was read when a step established the member. It says where the
// member is found and nothing about it, so no match of a locator is kept here.
import type { Configuration } from "../graph/configuration.js";
import { memberAt, memberKey, sameScope, scopeKey } from "../graph/position.js";
import type { LocatedMember, Recognition, RecognizedCollection } from "../modules/observability.js";

export type Targets = ReadonlyMap<string, LocatedMember>;

const readLocator = (recognition: Recognition, { collection, scope, key }: LocatedMember["member"]) =>
  recognition.find((item) => item.collection === collection && sameScope(item.scope, scope))?.members.find((item) => item.key === key)?.locator;

/** The targets of the members `configurations` stay at: as `recognition` reads them, else as they were established. */
export function heldTargets(targets: Targets, recognition: Recognition, ...configurations: readonly Configuration[]): Targets {
  const held = new Map<string, LocatedMember>();
  for (const configuration of configurations) {
    for (const stay of configuration.journeys.values()) {
      const member = memberAt(configuration, stay);
      if (!member) continue;
      const locator = readLocator(recognition, member);
      const known = locator ? { member, locator } : targets.get(memberKey(member));
      if (known) held.set(memberKey(member), known);
    }
  }
  return held;
}

/** The targets in the form lowering reads: the members of each collection and scope, with how each is found. */
export function recognitionOf(targets: Targets): Recognition {
  const collections = new Map<string, RecognizedCollection>();
  for (const { member: { collection, scope, key }, locator } of targets.values()) {
    const address = JSON.stringify([collection, scopeKey(scope)]);
    const found = collections.get(address);
    collections.set(address, { collection, scope, members: [...found?.members ?? [], { key, matches: {}, locator }] });
  }
  return [...collections.values()];
}
