import assert from "node:assert/strict";
import test from "node:test";

import { memberSatisfaction, qualifyingMembers, recognitionInformation, type Recognition, type ObservabilityModel } from "../../src/modules/observability.js";
import { graphOf } from "../support/graph.js";

const scope = [{ journey: "j" }];
const graph = graphOf({ j: { entries: { start: "row" }, states: { row: {} } } }, { collections: { rows: { member: "row", memberTransitions: {} } } });
const member = { collection: "rows", scope, key: "rename" };
const recognition: Recognition = [{ collection: "rows", scope, members: [
  { key: "rename", matches: { name: true, enabled: true } },
  { key: "delete", matches: { name: false } },
  { key: "unknown", matches: { name: true } }
] }];

test("ObservableCondition locators are conjunctive and scoped to one identified member", () => {
  assert.equal(memberSatisfaction(recognition, member, ["name", "enabled"]), true);
  assert.equal(memberSatisfaction(recognition, { ...member, key: "unknown" }, ["name", "enabled"]), undefined);
  assert.equal(memberSatisfaction(recognition, { ...member, key: "delete" }, ["name", "enabled"]), false);
  assert.equal(memberSatisfaction(recognition, undefined, ["name"]), undefined);
  assert.equal(memberSatisfaction(recognition, { ...member, scope: [{ journey: "elsewhere" }] }, ["name"]), undefined);
  assert.deepEqual(qualifyingMembers(recognition, "rows", scope, ["name", "enabled"]), { status: "incomplete", members: [member], recognized: 3 });
});

test("a match needs no complete inventory; known absence, unknown recognition and multiple matches differ", () => {
  assert.equal(memberSatisfaction(recognition, { ...member, key: "missing" }, ["name"]), undefined);
  const complete = [{ ...recognition[0]!, complete: true }];
  assert.equal(memberSatisfaction(complete, { ...member, key: "missing" }, ["name"]), false);
  const ambiguous = [{ ...recognition[0]!, members: [...recognition[0]!.members, { key: "another", matches: { name: true, enabled: true } }] }];
  assert.equal(qualifyingMembers(ambiguous, "rows", scope, ["name", "enabled"]).members.length, 2);
});

test("recognition validates locators and member scopes and detaches its immutable evidence", () => {
  const empty = new Map();
  const observability: ObservabilityModel = { observationBindings: empty, observationEvents: empty, inputModalityProfiles: empty, inputModalities: empty,
    locators: new Map(["name", "enabled"].map((id) => [id, { id, kind: "custom" as const }])), features: empty, instanceResolvers: empty, observableConditions: empty };
  const result = recognitionInformation(graph, observability, recognition);
  assert.ok(Object.isFrozen(result[0]!.members[0]!.matches));
  assert.throws(() => recognitionInformation(graph, observability, [{ ...recognition[0]!, scope: [{ journey: "unknown" }] }]), /unknown Journey/);
  assert.throws(() => recognitionInformation(graph, observability, [{ ...recognition[0]!, members: [{ key: "rename", matches: { missing: true } }] }]), /unknown locator/);
  assert.throws(() => recognitionInformation(graph, observability, [recognition[0]!, recognition[0]!]), /Duplicate or contradictory recognition/);
  assert.throws(() => recognitionInformation(graph, observability, [{ ...recognition[0]!, members: [recognition[0]!.members[0]!, recognition[0]!.members[0]!] }]), /Duplicate or contradictory recognized member/);
});
