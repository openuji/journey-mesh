// A file that is moved away is gone from the list the user is back at. What the page showed serves the one selection it
// was read for, so the next selection is resolved from a listing read again, in the same Journey occurrence or in a
// subsequent one, and nothing that was performed is resolved again.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import type { RecognizedMembers, ResolvedPath, ResolvedPathStep } from "@journey-mesh/plugin";
import type { Acquisition } from "../src/compile.js";
import { compiler } from "./support/files-page.js";
import { collection, inPlace, inPlaceSelect, listed, movedFile, movedOut, movedOutSelect } from "./support/moved-file.js";

const directory = await mkdtemp(join(tmpdir(), "moved-file-"));
after(() => rm(directory, { recursive: true, force: true }));
const source = join(directory, "moved-file.jsonld");
await writeFile(source, JSON.stringify(movedFile()));
const { materialisation } = await compiler();

/** Resolves `scenario` forward, the page showing `listings` in turn. */
async function resolved(scenario: string, select: readonly object[], listings: readonly RecognizedMembers[]) {
  const stops: ResolvedPath[] = [];
  const request = { resolver: { use: "scenario", options: { select } } };
  const path = await materialisation!.resolvePath(source, scenario, request, async (partial) => {
    stops.push(partial);
    return listings[stops.length - 1]!;
  });
  return { path, stops, again: (acquired: unknown) => materialisation!.resolvePath(source, scenario, { ...request, acquired }) };
}

/** The file that each movement into the list's members enters. */
const selected = (steps: readonly ResolvedPathStep[]) => steps.flatMap((step) =>
  step.kind === "required-movement" && step.transition.id === "urn:t:select" ? [step.destinationLocator!.locator.accessibleName] : []);
const movements = (steps: readonly ResolvedPathStep[]) => steps.flatMap((step) => step.kind === "required-movement" ? [step.transition.id.split(":").at(-1)] : []);

for (const [occurrence, scenario, select, listings, taken] of [
  ["the same Journey occurrence", inPlace, inPlaceSelect, [listed("Report.pdf"), listed("Notes.txt")], ["select", "move-in-place", "back", "select", "move-in-place"]],
  ["a subsequent Journey occurrence", movedOut, movedOutSelect, [listed("Report.pdf", "Notes.txt"), listed("Notes.txt")], ["select", "move", "select"]]
] as const) {
  test(`after a file is moved away, the list is read again in ${occurrence}, and earlier selections keep their file`, async () => {
    const { path, stops } = await resolved(scenario, select, listings);
    assert.deepEqual(stops.map((stop) => stop.frontier && "recognition" in stop.frontier && stop.frontier.recognition.collection), [collection, collection]);
    assert.deepEqual(movements(path.steps).filter((name) => name !== "return"), taken);
    assert.deepEqual(selected(path.steps), ["Report.pdf", "Notes.txt"]);
    // What was performed is never resolved again: every stop begins the path as it ends up.
    for (const stop of stops) assert.deepEqual(path.steps.slice(0, stop.steps.length), stop.steps);
  });
}

test("the answers for the same list read twice are not interchangeable", async () => {
  const { path, again } = await resolved(inPlace, inPlaceSelect, [listed("Report.pdf"), listed("Notes.txt")]);
  const [first, second] = path.acquired as readonly Acquisition[];
  assert.deepEqual((await again([first, second])).steps, path.steps);
  await assert.rejects(again([second, first]), /What was recorded next was read for urn:collection:files .* is asked for now: materialise again/);
});
