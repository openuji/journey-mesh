// What a path needs of a page: where it stops, what is read from the page there, and that nothing is performed twice.
import assert from "node:assert/strict";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { materialiseSuite, runSuite, validateSuite, type MaterialiseOptions } from "../src/index.js";
import { readMaterialisation } from "../src/materialisation/record.js";
import { itemsSource, materialisableProject, type Json } from "./support/materialisable-project.js";
import { files, menu, needs, page, recognisingProject, showing, type Need } from "./support/recognising-project.js";

async function project(t: TestContext, answers?: Readonly<Record<string, unknown>>, needed?: readonly Need[], change?: (config: Json) => void) {
  const created = await recognisingProject(answers, needed, change);
  t.after(() => rm(created.directory, { recursive: true, force: true }));
  return { ...created, materialise: (options: MaterialiseOptions = {}) => materialiseSuite(created.config, options), record: async () => (await readMaterialisation(created.path("generated/buy.yaml")))!.record! };
}

const keyboard = (...movements: readonly string[]) => movements.map((name) => `${name} first keyboard`);
const pointer = (...movements: readonly string[]) => movements.map((name) => `${name} first pointer`);
const asked = (collection: string) => `recognize ${collection}`;

test("the path is performed as far as it goes, the page is asked for what it needs there, and every step is performed once", async (t) => {
  const { config, materialise, events, record } = await project(t);
  const { tests: [buy] } = await materialise();
  assert.equal(buy!.kind, "materialised");
  assert.deepEqual(await events(), [
    "service",
    "environment", "session", ...keyboard("Open"), asked(files), ...keyboard("Add"), asked(menu), ...keyboard("Pay"),
    "environment", "session", ...pointer("Open"), asked(files), ...pointer("Add"), asked(menu), ...pointer("Pay"),
    "released"
  ]);

  const { path, version } = await record();
  const [item, order] = path;
  assert.equal(version, 3);
  assert.deepEqual(item!.acquired, {
    [files]: { members: page[files]!.members, complete: true },
    [menu]: { members: page[menu]!.members, complete: true, intended: 0 }
  });
  assert.match(item!.resolution!, /^[0-9a-f]{64}$/);
  assert.deepEqual([order!.acquired, order!.resolution], [undefined, undefined], "an item that needs nothing of the page records nothing of it");

  assert.deepEqual(await validateSuite(config), { tests: ["buy"] });
  assert.equal((await runSuite(config)).ok, true);
  assert.deepEqual((await events()).filter((line) => line.startsWith("recognize")), [], "performing a document never reads the page");
});

test("a long path that is fixed before the page is asked is not performed again for what follows", async (t) => {
  const names = Array.from({ length: 30 }, (_, index) => `Step ${index + 1}`);
  const { path, write, materialise, events } = await project(t, page, [{ collection: files, before: 41, segment: "item" }, { collection: menu, before: 61, segment: "item" }]);
  await write("item.json", itemsSource(...names));
  const { tests: [buy] } = await materialise();
  assert.equal(buy!.kind, "materialised", JSON.stringify(buy));
  const performed = await events();
  assert.deepEqual(performed.filter((line) => line.endsWith("first keyboard")), [...keyboard(...names), ...keyboard("Pay")], "each step of the prefix once, in order");
  assert.equal(performed[performed.indexOf(asked(files)) - 1], "Step 20 first keyboard", "what is asked is asked where the path stopped");
  assert.equal((await readMaterialisation(path("generated/buy.yaml")))!.record!.path[0]!.operations.length, 61);
});

test("each journey item is asked about the members its own path needs, where its own path stops", async (t) => {
  const { materialise, events, record } = await project(t, page, [...needs, { collection: files, before: 1, segment: "order" }]);
  const { tests: [buy] } = await materialise();
  assert.equal(buy!.kind, "materialised");
  assert.deepEqual((await events()).slice(2, 9), ["session", ...keyboard("Open"), asked(files), ...keyboard("Add"), asked(menu), asked(files), ...keyboard("Pay")].slice(0, 7));
  const { path } = await record();
  assert.deepEqual(path.map(({ journey, acquired }) => [journey, Object.keys(acquired as object)]), [["item", [files, menu]], ["order", [files]]]);
});

test("input modes that were shown different members cannot share a path, and the previous generation stays", async (t) => {
  const { path, config, configure, materialise, generated } = await project(t);
  await materialise();
  const before = await readMaterialisation(path("generated/buy.yaml"));
  await configure((raw) => { raw.executors.web.options.members = { ...page, [files]: [showing(["report", "notes"]), showing(["report", "memo"])] }; });
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "failed");
  assert.equal(buy!.error.message, "Journey item: input modes keyboard and pointer recognized its members differently, so one path cannot be prepared for both");
  assert.deepEqual(await generated(), ["buy.yaml", "buy.yaml.<digest>.json"]);
  assert.deepEqual(await readMaterialisation(path("generated/buy.yaml")), before);
  await configure(() => {});
  assert.deepEqual(await validateSuite(config), { tests: ["buy"] });
});

test("a page that shows nothing of what is needed, or a provider that refuses, fails the test and publishes nothing", async (t) => {
  const missing = await project(t, { [files]: page[files] });
  const { tests: [absent] } = await missing.materialise();
  assert.ok(absent!.kind === "failed");
  assert.match(absent!.error.message, /^Journey item: the fixture page shows no urn:collection:options$/);
  assert.deepEqual(await missing.generated(), []);

  const unknown = await project(t, { ...page, [menu]: { refused: { kind: "unknown-intent", message: "the policy cannot say which member a user arrives at" } } });
  const { tests: [refused] } = await unknown.materialise();
  assert.ok(refused!.kind === "failed");
  assert.equal(refused!.error.message, "the policy cannot say which member a user arrives at");
  assert.deepEqual(await unknown.generated(), []);
});

test("where focus is not where a user is meant to arrive fails the movement that arrived, and the gate lets nothing follow it", async (t) => {
  const arrival = (focused: number) => showing(["Open", "Share"], { intended: 0, focused });
  const { materialise, events, generated } = await project(t, { ...page, [menu]: [arrival(1), arrival(0)] });
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "failed");
  assert.match(buy!.error.message, /^Add \(.*\): the intended way did not end where a user is meant to arrive \(focus is at Share, but a user is meant to arrive at Open\), and no other led on: the application may have changed: /);
  assert.deepEqual((await events()).slice(-3), [...keyboard("Add"), asked(menu), "released"], "after the movement that arrived, nothing was performed, and not the pointer way that it declares either");
  assert.deepEqual(await generated(), [], "nothing is published, so what was published before stays");
  const where = await project(t, { ...page, [menu]: arrival(0) });
  const { tests: [fine] } = await where.materialise();
  assert.equal(fine!.kind, "materialised", "the same page with focus where a user is meant to arrive is prepared");
});

test("a canonical interaction that fails after the page was read continues as it does anywhere else, and nothing is dispatched twice", async (t) => {
  const { materialise, events } = await project(t, page, needs, (config) => {
    config.executors.web.options.broken = ["first keyboard"];
    config.tests.buy.inputModes.pop();
  });
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "materialised", JSON.stringify(buy));
  assert.deepEqual(buy!.failures.map(({ transition }) => transition), ["Open", "Add", "Pay"]);
  assert.deepEqual((await events()).slice(3, -1), [
    ...keyboard("Open"), ...pointer("Open"), asked(files), ...keyboard("Add"), ...pointer("Add"), asked(menu), ...keyboard("Pay"), ...pointer("Pay")
  ]);
});

test("a resolution that does not begin as what was performed stops the preparation before anything is performed again", async (t) => {
  const { materialise, events, generated } = await project(t, page, [{ ...needs[0]!, diverges: true } as Need]);
  const { tests: [buy] } = await materialise();
  assert.ok(buy!.kind === "failed");
  assert.match(buy!.error.message, /^Journey item: resolving it with what the page showed does not continue what was performed, which diverges at item\/.*:open$/);
  assert.deepEqual((await events()).filter((line) => line.startsWith("Open")), keyboard("Open"));
  assert.deepEqual(await generated(), []);
});

/** The record of the document generated at `generated/`, changed in place: it is named after the document, which does not change. */
async function amend({ path }: Pick<Awaited<ReturnType<typeof project>>, "path">, change: (record: Json) => void) {
  const file = path(`generated/${(await readdir(path("generated"))).find((name) => name.endsWith(".json"))!}`);
  const record = JSON.parse(await readFile(file, "utf8"));
  change(record);
  await writeFile(file, JSON.stringify(record));
}

test("a document is performed with what the page showed, and not with another resolution of it", async (t) => {
  const created = await project(t);
  await created.materialise();
  await amend(created, ({ path }) => { path[0].resolution = "0".repeat(64); });
  await assert.rejects(validateSuite(created.config), /was generated for another resolution of journey item; run journey-mesh materialise --test buy/);
  await assert.rejects(runSuite(created.config), /was generated for another resolution of journey item/);
  assert.equal((await created.events()).filter((line) => line.startsWith("Open")).length, 2, "nothing but the preparation ever ran");

  const changed = await project(t);
  await changed.materialise();
  await amend(changed, ({ path }) => { path[0].acquired[files].members.pop(); });
  await assert.rejects(validateSuite(changed.config), /was generated for another resolution of journey item/);
});

test("a path that still lacks what the page shows does not compile, without a provider asking for it", async (t) => {
  const created = await project(t);
  await created.materialise();
  await created.events();
  await amend(created, ({ path }) => { delete path[0].acquired; delete path[0].resolution; });
  await assert.rejects(validateSuite(created.config), /Journey item still lacks the members of urn:collection:files/);
  await assert.rejects(runSuite(created.config), /Journey item still lacks the members of urn:collection:files/);
  assert.deepEqual(await created.events(), [], "no service starts, and nothing is asked of a page");
});

test("an earlier record is still read for a path that needs nothing of the page", async (t) => {
  const created = await materialisableProject();
  t.after(() => rm(created.directory, { recursive: true, force: true }));
  await materialiseSuite(created.config);
  for (const version of [1, 2]) {
    await amend(created, (record) => { record.version = version; });
    assert.equal((await runSuite(created.config)).ok, true, `version ${version}`);
  }
});

test("a record that resolves from an accumulated representation is refused, and has to be generated again", async (t) => {
  const created = await project(t);
  await created.materialise();
  await amend(created, (record) => {
    record.version = 2;
    record.path[0].representation = record.path[0].acquired;
    delete record.path[0].acquired;
  });
  await assert.rejects(validateSuite(created.config), /was written by another version of journey-mesh; remove it with its document and run journey-mesh materialise again/);
});
