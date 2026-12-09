import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUjgDocument, toJourneyMapDocument } from "@openuji/journey-model-ujg";
import { buildReport, selectJourneyMaps } from "../src/index.js";
import { collectivesTest } from "./collectives-fixture.js";
import { fixtureConfig, suiteRun, writeRun } from "./fixtures.js";

test("phase selection hides only excluded journeys and preserves the record", async () => {
  const saved = await collectivesTest();
  const before = JSON.stringify(saved);
  const selection = selectJourneyMaps(saved, ["urn:phase:setup"]);
  assert.deepEqual(selection.errors, []);
  assert.deepEqual(selection.maps[0].segments.map((segment) => segment.id), ["sharing"]);
  assert.deepEqual(selection.maps[0].rootStartIds, ["urn:composite:collective-own:sharing"]);
  assert.equal(JSON.stringify(saved), before);
  assert.equal(selectJourneyMaps(saved).maps[0].rootStartIds.length, 2);
  assert.deepEqual(selectJourneyMaps(saved, ["urn:phase:setup", "urn:phase:sharing"]), { maps: [], errors: [] });
});

test("a broken map is a report error: the test verdict and execution evidence are unchanged", async () => {
  const saved = await collectivesTest();
  const document = saved.views.collectives.document as { steps: Record<string, { compositeStateRef: string }> };
  Object.values(document.steps)[0].compositeStateRef = "urn:missing";
  const selection = selectJourneyMaps(saved);
  assert.equal(selection.maps.length, 0);
  assert.match(selection.errors[0], /missing composite state urn:missing/);
  const directory = await writeRun(await mkdtemp(join(tmpdir(), "journey-map-errors-")), suiteRun([saved]));
  const record = await readFile(join(directory, "tests/collective-own/run.json"), "utf8");
  const { model, tests } = await buildReport(directory, { config: fixtureConfig() });
  assert.equal(model.ok, true);
  assert.equal(tests[0].ok, true);
  assert.deepEqual(tests[0].mapErrors, selection.errors);
  assert.deepEqual(model.errors, selection.errors.map((message) => ({ name: "JourneyMapError", message, test: "collective-own" })));
  assert.equal(await readFile(join(directory, "tests/collective-own/run.json"), "utf8"), record);
});

test("a segment is drawn from the journeys its planned States are in, whatever its model selected", async () => {
  const saved = await collectivesTest();
  const renamed = { ...saved, segments: saved.segments.map((segment) => ({ ...segment, journeyId: `urn:unrelated:${segment.id}` })) };
  const drawn = (record: typeof saved) => selectJourneyMaps(record).maps.map((map) => ({ view: map.view, segments: map.segments.map((segment) => segment.id), rootStartIds: map.rootStartIds }));
  assert.deepEqual(drawn(renamed), drawn(saved));
  assert.deepEqual(drawn(saved), [{ view: "collectives", segments: ["login", "sharing"], rootStartIds: ["urn:composite:collective-own:login", "urn:composite:collective-own:sharing"] }]);
});

/** A root Journey whose entry State is a composite holding an inner Journey, with the given entries indexed. */
function nestedRecord(indexed: readonly string[], state = "urn:state:inner"): Parameters<typeof selectJourneyMaps>[0] {
  const ed = (module: string) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`;
  const journey = (name: string, state: Record<string, unknown>) => ({
    id: `urn:journey:${name}`, type: "Journey", label: name, defaultEntry: `urn:entry:${name}`,
    entries: [{ id: `urn:entry:${name}`, type: "JourneyEntry", state: state.id }], states: [state]
  });
  const document = toJourneyMapDocument(parseUjgDocument(JSON.stringify({
    "@context": [ed("core"), ed("graph")], id: "urn:nested", type: "UJGDocument", nodes: [
      { id: "urn:index", type: "JourneyEntryIndex", entries: indexed },
      { id: "urn:composite:outer", type: "CompositeState", label: "Outer", subjourneys: ["urn:journey:outer"] },
      journey("outer", { id: "urn:composite:inner", type: "CompositeState", label: "Inner", subjourneys: ["urn:journey:inner"] }),
      journey("inner", { id: "urn:state:inner", type: "State", label: "Inner state" })
    ]
  })));
  const target = { expectedMatchCount: 1, bindings: [] };
  const operation = { id: "observe", sequence: 0, kind: "state" as const, segment: "item", actorId: "urn:user", touchpointId: "urn:touchpoint", entry: { id: "urn:entry:inner", stateId: "urn:state:inner" }, state: { id: state }, surface: { id: "urn:surface" }, target: { ...target, observation: { stateId: state, surfaceId: "urn:surface", ...target } } };
  return { segments: [{ id: "item", journeyId: "urn:scenario:item", executor: "web", view: "nested" }], views: { nested: { format: "journey-map", document } }, plan: { id: "plan", operations: [operation] } };
}

test("a State inside a nested journey is drawn from the indexed journey that encloses it", () => {
  assert.deepEqual(selectJourneyMaps(nestedRecord(["urn:entry:outer"])), {
    maps: [{ view: "nested", segments: nestedRecord(["urn:entry:outer"]).segments, rootStartIds: ["urn:composite:outer"] }], errors: []
  });
});

test("a State in no journey with a discoverable entry, or in several, is an explicit map error", () => {
  assert.deepEqual(selectJourneyMaps(nestedRecord(["urn:entry:outer"], "urn:state:elsewhere")).errors, [
    "Journey map nested: segment item: State urn:state:elsewhere is in no journey with a discoverable entry"
  ]);
  assert.deepEqual(selectJourneyMaps(nestedRecord(["urn:entry:outer", "urn:entry:inner"])).errors, [
    "Journey map nested: segment item: State urn:state:inner is in several journeys with discoverable entries: urn:journey:inner, urn:journey:outer"
  ]);
  const unplanned = nestedRecord(["urn:entry:outer"]);
  assert.deepEqual(selectJourneyMaps({ ...unplanned, plan: { id: "plan", operations: [] } }).errors, ["Journey map nested: segment item has no planned State"]);
});

test("a missing discovery catalogue is an explicit map error, not inferred topology", async () => {
  const saved = await collectivesTest();
  delete (saved.views.collectives.document as { journeyEntryIndex?: unknown }).journeyEntryIndex;
  assert.match(selectJourneyMaps(saved).errors[0], /no root journey or JourneyEntryIndex/);
});
