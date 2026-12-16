// The experiment of `spike.md`: whether one semantic situation, an occurrence tree with the concrete evidence held
// about it, is enough to resolve its successor, on a listing that a file is moved out of.
import assert from "node:assert/strict";
import test from "node:test";

import type { RecognizedMembers } from "@journey-mesh/plugin";
import { integrate } from "../../src/acquisition.js";
import { candidateRef } from "../../src/graph/candidates.js";
import type { Configuration } from "../../src/graph/configuration.js";
import { memberAt, scopeOf } from "../../src/graph/position.js";
import { locatedAround } from "../../src/modules/observability.js";
import { movementFrontier } from "../../src/planner/frontier.js";
import { createKernel, type Candidate } from "../../src/planner/kernel.js";
import { replay } from "../../src/planner/replay.js";
import type { ProposedStep } from "../../src/planner/resolver.js";
import type { RepresentationInput } from "../../src/representation.js";
import { occurrenceOf } from "../support/configurations.js";
import { modelOf } from "../support/documents.js";
import { exact } from "../support/files-page.js";
import { readFixture, tester } from "../support/observable.js";
import { establish, frontiersOf, resolve, type Situation } from "./situation.js";

const model = await modelOf(await readFixture(new URL("../fixtures/ed/semantics/moved-file.yamlld", import.meta.url)));
const opened = createKernel(model).open({ entry: "urn:e:app" });

const listed = (...names: readonly string[]): RecognizedMembers => ({
  complete: true,
  members: names.map((accessibleName) => ({ locator: { role: "listitem", accessibleName, features: exact }, matches: {} }))
});
const taking = (edge: string, key?: string) => (candidate: Candidate) => candidate.edge === edge && (key === undefined || candidate.targetMember?.key === key);
const listing = (configuration: Configuration) => occurrenceOf(configuration, "urn:j:files");
/** The members `select` may enter: an undefined one is a destination that nothing is known of. */
const selectable = ({ configuration, representation }: Situation) => createKernel(model, representation).permittedMoves(configuration)
  .filter(taking("urn:t:select")).map((candidate) => candidate.targetMember?.key);

/** The frontier of `select` at the opening. */
const atListing = { session: tester, ...movementFrontier(model, [], createKernel(model).candidates(opened)[0]!)! };

// ---------------------------------------------------------------------------------------------------------------------
// The limitation, with production operations only: one representation, keyed by address, over a whole path.
// ---------------------------------------------------------------------------------------------------------------------

const recognized = (...names: readonly string[]) => integrate(model, atListing, listed(...names)).representation as RepresentationInput;
const earlier = recognized("Report.pdf", "Notes.txt");
const later = recognized("Notes.txt");

/** The configuration and proposed steps of `movements` from the opening, under one representation. */
function walk(representation: RepresentationInput, movements: readonly (readonly [string, string?])[]) {
  const kernel = createKernel(model, representation);
  let configuration = opened;
  const steps: ProposedStep[] = [{ open: { entry: "urn:e:app", session: tester } }];
  for (const [edge, key] of movements) {
    const [candidate, ...more] = kernel.permittedMoves(configuration).filter(taking(edge, key));
    assert.ok(candidate && !more.length, `one permitted ${edge}`);
    steps.push({ move: candidateRef(candidate), session: tester });
    configuration = kernel.apply(configuration, candidate);
  }
  return { configuration, steps };
}
const movedAway = [["urn:t:select", "Report.pdf"], ["urn:t:move"], ["urn:t:return"]] as const;

test("1. evidence stated at an address is still offered at a subsequent occurrence of it", () => {
  const { configuration } = walk(earlier, movedAway);
  assert.notEqual(listing(configuration).id, listing(opened).id);
  const offered = createKernel(model, earlier).permittedMoves(configuration);
  assert.deepEqual(offered.map((candidate) => candidate.targetMember?.key), ["Notes.txt", "Report.pdf"]);
  assert.deepEqual(offered.flatMap((candidate) => movementFrontier(model, [], candidate) ?? []), []);
});

test("2. what is recognized there later cannot be added", () => {
  assert.throws(() => integrate(model, atListing, listed("Notes.txt"), earlier), /was recognized before, and is not the same now/);
});

test("3. replacing the evidence takes back the earlier movement", () => {
  const [selected] = createKernel(model, earlier).permittedMoves(opened).filter(taking("urn:t:select", "Report.pdf"));
  assert.throws(() => createKernel(model, later).apply(opened, selected!), /is not offered by the current configuration/);
});

test("4. one representation per path cannot say that a collection differed between two occurrences of it", () => {
  const path = (key: string) => walk(earlier, [...movedAway, ["urn:t:select", key]]).steps;
  const verify = (representation: RepresentationInput, steps: readonly ProposedStep[]) =>
    replay(model, { name: "spike" }, [{ name: "moved", steps }], createKernel(model, representation));
  // What happened replays under the earlier evidence only because the later listing is a subset of it.
  assert.doesNotThrow(() => verify(earlier, path("Notes.txt")));
  // The same representation equally admits selecting, at the later occurrence, the file that was moved.
  assert.doesNotThrow(() => verify(earlier, path("Report.pdf")));
  // The later listing alone denies what was done before the move.
  assert.throws(() => verify(later, path("Notes.txt")), /is not a current supported candidate/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Propagation, where the Graph replaces the Journey occurrence that holds the listing.
// ---------------------------------------------------------------------------------------------------------------------

const picture = ({ configuration, representation }: Situation) =>
  JSON.stringify([[...configuration.journeys], [...configuration.composites], configuration.next, representation]);

const initial: Situation = Object.freeze({ configuration: opened, representation: {} });
const A = establish(model, initial, atListing, listed("Report.pdf", "Notes.txt"));
const B = resolve(model, A, taking("urn:t:select", "Report.pdf"));
const pictured = [picture(A), picture(B)];
const moved = resolve(model, B, taking("urn:t:move"));
const back = resolve(model, moved, taking("urn:t:return"));
const [asked] = frontiersOf(model, back);
const C = establish(model, back, { session: tester, ...asked! }, listed("Notes.txt"));
const D = resolve(model, C, taking("urn:t:select"));

test("5. selecting a member takes a new stay and keeps what is needed to operate on the member", () => {
  const [before, after] = [listing(A.configuration), listing(B.configuration)];
  assert.deepEqual([after.id, after.member?.key], [before.id, "Report.pdf"]);
  assert.notEqual(after.vertexOccurrence, before.vertexOccurrence);
  assert.deepEqual(B.representation.recognition, A.representation.recognition);
  const scope = scopeOf(B.configuration, after);
  assert.deepEqual(locatedAround(model.graph, B.representation.recognition!, scope, memberAt(B.configuration, after)).own?.locator,
    { role: "listitem", accessibleName: "Report.pdf", features: exact });
});

test("6. a subsequent Journey occurrence holds no evidence, and asks at the same address", () => {
  assert.notEqual(listing(back.configuration).id, listing(B.configuration).id);
  assert.deepEqual(back.representation, { structure: { movements: [] }, recognition: [] });
  assert.deepEqual(frontiersOf(model, back), frontiersOf(model, initial));
  assert.throws(() => resolve(model, back, taking("urn:t:select")), /destination of urn:t:select is unknown/);
});

test("7. what is established there resolves the next relationship", () => {
  assert.deepEqual(selectable(C), ["Notes.txt"]);
  assert.equal(D.taken.targetMember?.key, "Notes.txt");
  assert.equal(listing(D.configuration).member?.key, "Notes.txt");
});

test("8. later evidence does not reinterpret an earlier situation", () => {
  assert.deepEqual([picture(A), picture(B)], pictured);
  assert.equal(picture(resolve(model, A, taking("urn:t:select", "Report.pdf"))), picture(B));
  assert.throws(() => integrate(model, atListing, listed("Notes.txt"), A.representation), /was recognized before/);
});

test("9. a situation refuses what it does not ask for, and cannot tell when an answer was observed", () => {
  for (const established of [A, B, C]) {
    assert.throws(() => establish(model, established, atListing, listed("Notes.txt")), /does not ask/);
  }
  // The first occurrence's listing, answered late to the same address, is accepted at the subsequent one.
  const stale = establish(model, back, atListing, listed("Report.pdf", "Notes.txt"));
  assert.deepEqual(selectable(stale), ["Notes.txt", "Report.pdf"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// The contrasting case: the same retention rule, within one Journey occurrence.
// ---------------------------------------------------------------------------------------------------------------------

test("10. NEGATIVE: within one Journey occurrence the rule keeps evidence that no longer applies", () => {
  const again = resolve(model, resolve(model, B, taking("urn:t:move-in-place")), taking("urn:t:back"));
  const [before, after] = [listing(A.configuration), listing(again.configuration)];
  assert.deepEqual([after.id, after.vertex], [before.id, before.vertex]);
  assert.notEqual(after.vertexOccurrence, before.vertexOccurrence);
  // Report.pdf was moved away, yet the situation still offers it and asks for nothing.
  assert.deepEqual(again.representation.recognition, A.representation.recognition);
  assert.deepEqual(frontiersOf(model, again), []);
  assert.deepEqual(selectable(again), ["Notes.txt", "Report.pdf"]);
  assert.throws(() => establish(model, again, atListing, listed("Notes.txt")), /does not ask/);
  assert.throws(() => integrate(model, atListing, listed("Notes.txt"), again.representation), /was recognized before/);
});
