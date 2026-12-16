// A file that is moved away is gone from the list the user is back at. With the UJG model, the page is read again for the
// next selection, once every earlier step was performed, and no earlier step is performed or resolved again.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { materialiseSuite, runSuite } from "../src/index.js";
import { readMaterialisation } from "../src/materialisation/record.js";
import { collection, inPlace, inPlaceSelect, listed, movedFile, movedOut, movedOutSelect } from "../../model-ujg/test/support/moved-file.js";
import { materialisableProject, type Json } from "./support/materialisable-project.js";

async function project(t: TestContext, scenario: string, select: readonly object[], listings: readonly object[], change: (config: Json) => void = () => {}) {
  const created = await materialisableProject((config) => {
    // Both input modes are answered by one provider, so what the page shows in turn is stated once for each.
    config.executors.web.options.members = { [collection]: [...listings, ...listings] };
    config.tests.buy.journeys = [{ id: "item", source: "./moved.jsonld", select: scenario, executor: "web", resolver: { use: "scenario", options: { select } } }];
    config.tests.buy.inputModes = ["keyboard", "pointer"].map((mode) => ({ id: mode, journeys: { item: mode } }));
    change(config);
  });
  t.after(() => rm(created.directory, { recursive: true, force: true }));
  await created.write("moved.jsonld", JSON.stringify(movedFile()));
  return created;
}

const read = `recognize ${collection}`;
/** What was done in one input mode: the page read, and each step by its way. */
const performed = (mode: string, steps: readonly string[]) => ["session", ...steps.map((step) => step === read ? step : `${step} first ${mode}`)];
const lines = (events: readonly string[]) => events.filter((line) => !["service", "environment", "released"].includes(line));

for (const [occurrence, scenario, select, listings, steps] of [
  ["the same Journey occurrence", inPlace, inPlaceSelect, [listed("Report.pdf"), listed("Notes.txt")],
    [read, "Select", "Move in place", "Back", read, "Select", "Move in place"]],
  ["a subsequent Journey occurrence", movedOut, movedOutSelect, [listed("Report.pdf", "Notes.txt"), listed("Notes.txt")],
    [read, "Select", "Move", read, "Select"]]
] as const) {
  test(`a list is read again after a file is moved away in ${occurrence}, and the document is performed without reading it`, async (t) => {
    const { config, path, events } = await project(t, scenario, select, listings);
    const { tests: [outcome] } = await materialiseSuite(config);
    assert.equal(outcome!.kind, "materialised", JSON.stringify(outcome));
    assert.deepEqual(lines(await events()), [...performed("keyboard", steps), ...performed("pointer", steps)]);
    assert.equal(((await readMaterialisation(path("generated/buy.yaml")))!.record!.path[0]!.acquired as readonly unknown[]).length, 2);

    assert.equal((await runSuite(config)).ok, true);
    const offline = steps.filter((step) => step !== read);
    assert.deepEqual(lines(await events()), [...performed("keyboard", offline), ...performed("pointer", offline)]);
  });
}

test("the list is not read for a later selection when an earlier movement failed", async (t) => {
  const { config, events, generated } = await project(t, inPlace, inPlaceSelect, [listed("Report.pdf"), listed("Notes.txt")], (raw) => {
    raw.executors.web.options.brokenUncertain = ["first keyboard"];
  });
  const { tests: [outcome] } = await materialiseSuite(config);
  assert.equal(outcome!.kind, "failed", JSON.stringify(outcome));
  assert.deepEqual(lines(await events()), performed("keyboard", [read, "Select"]));
  assert.deepEqual(await generated(), []);
});
