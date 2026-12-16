// Dependency boundaries of the binding, checked on its sources through every form of import and transitively: each
// specification domain sees only the domains its specification depends on, document vocabulary stays at the edge, and
// each layer depends only on the layers below it.
import assert from "node:assert/strict";
import test from "node:test";

import { modules, type EdModule } from "../src/versions/ed/terms.js";
import { importsOf, reach, readSources, type Sources } from "./support/sources.js";

/** The dependencies each module of the pinned specification declares in its `config.json`. */
const dependencies: Readonly<Record<EdModule, readonly EdModule[]>> = {
  core: [],
  graph: ["core"],
  surface: ["graph"],
  condition: ["graph"],
  l10n: ["graph"],
  effect: ["graph"],
  "entry-binding": ["graph"],
  scenario: ["graph", "condition"],
  observability: ["surface", "l10n", "condition"],
  operability: ["graph", "surface", "observability"],
  artifact: ["core", "effect", "l10n", "surface"]
};
const withDependencies = (domain: EdModule): EdModule[] => [domain, ...dependencies[domain].flatMap(withDependencies)];

/** Where a domain lives: its own folder when it has one, otherwise one file. */
const ownPaths: Partial<Record<EdModule, string>> = { graph: "graph/", surface: "surface/" };
const pathOf = (domain: EdModule) => ownPaths[domain] ?? `modules/${domain}.ts`;

/** What every module may use: how the binding refuses something, and the workspace's immutable copies beneath it. */
const everywhere = ["errors.ts", "@journey-mesh/core"];
/** What the structural rules of the document edge share. */
const documentEdge = ["document.ts", ...["graph", "terms", "vocabulary", "rules/core"].map((name) => `versions/ed/${name}.ts`)];

type Boundary = Readonly<{ within: string; only: readonly string[] }>;
/** Everything the sources under `within` may depend on besides each other, directly or not. */
const boundaries: readonly Boundary[] = [
  ...modules.map((domain) => ({ within: pathOf(domain), only: withDependencies(domain).map(pathOf) })),
  ...modules.map((domain) => ({ within: `versions/ed/rules/${domain}.ts`, only: documentEdge })),
  { within: "representation.ts", only: withDependencies("observability").map(pathOf) },
  { within: "model/", only: modules.map(pathOf) },
  { within: "versions/ed/build.ts", only: [...documentEdge, "versions/ed/rules/", "model/model.ts", ...modules.map(pathOf)] }
];

/** Raw documents and their vocabulary, which nothing past the document edge reads. */
const documents = ["document.ts", "versions/"];
/** What the sources under each layer must not depend on, directly or not. */
const forbidden: Readonly<Record<string, readonly string[]>> = {
  "planner/": [...documents, "lowering/", "projections/"],
  "lowering/": [...documents, "planner/", "projections/"],
  "projections/": [...documents, "planner/", "lowering/"]
};

const under = (path: string, places: readonly string[]) => places.some((place) => path === place || (place.endsWith("/") && path.startsWith(place)));

function violations(sources: Sources): string[] {
  const chainsFrom = (place: string, crossing: (target: string) => boolean) => [...sources.keys()]
    .filter((file) => under(file, [place]))
    .flatMap((file) => [...reach(sources, file)].filter(([target]) => crossing(target)).map(([, chain]) => chain));
  return [
    ...boundaries.flatMap(({ within, only }) => chainsFrom(within, (target) => !under(target, [within, ...only, ...everywhere]))),
    ...Object.entries(forbidden).flatMap(([layer, banned]) => chainsFrom(layer, (target) => under(target, banned)))
  ];
}

test("every source of a domain, its rules, the model and the layers stays inside its boundary", async () => {
  const sources = await readSources();
  const places = [...boundaries.map(({ within }) => within).filter((within) => !within.startsWith("versions/ed/rules/")), ...Object.keys(forbidden)];
  for (const place of places) assert.ok([...sources.keys()].some((file) => under(file, [place])), `${place} has sources`);
  assert.deepEqual(violations(sources), []);
});

test("what executes or presents a plan reads the Graph's records and leaves its semantics to the planner", async () => {
  const sources = await readSources();
  for (const file of [...sources.keys()].filter((name) => under(name, ["lowering/", "projections/"]))) {
    for (const target of importsOf(sources, file)) assert.ok(target === "graph/model.ts" || !under(target, ["graph/"]), `${file} imports ${target}`);
  }
});

const inSources = (places: readonly string[]) => places.map((place) => (place.startsWith("@") ? place : `src/${place}`));

test("the document tests of a domain load the document edge and the records, never planning or execution", async () => {
  const sources = await readSources("./");
  for (const domain of modules) {
    const file = `test/document/${domain}.test.ts`;
    assert.ok(sources.has(file), `${domain} has document tests`);
    for (const [target, chain] of reach(sources, file)) assert.ok(!under(target, inSources(Object.keys(forbidden))), chain);
  }
});

test("the semantic tests of a domain load its own dependencies only: no document, no planning and no other domain", async () => {
  const sources = await readSources("./");
  // The helpers that write Graph data and records by hand are themselves held to what the test may load.
  const helpers = ["test/support/graph.ts", "test/support/records.ts", "node:assert/strict", "node:test"];
  const domainOf = (file: string) => modules.find((domain) => (domain === "graph" ? under(file, ["test/graph/"]) : file === `test/modules/${domain}.test.ts`));
  const files = [...sources.keys()].filter((file) => under(file, ["test/graph/", "test/modules/"]));
  assert.ok(files.length > 0);
  for (const file of files) {
    const domain = domainOf(file);
    assert.ok(domain !== undefined, `${file} tests a specification module`);
    const allowed = [...inSources([...withDependencies(domain).map(pathOf), ...everywhere]), ...helpers];
    for (const [target, chain] of reach(sources, file)) assert.ok(under(target, allowed), chain);
  }
});

test("rules, records and construction exist per specification module only", async () => {
  const known = new Set<string>(modules);
  for (const file of (await readSources()).keys()) {
    const name = /^(?:modules|versions\/ed\/rules)\/(.+)\.ts$/.exec(file)?.[1];
    assert.ok(name === undefined || known.has(name), `${file} belongs to a specification module`);
  }
});

test("a boundary is crossed by every form of import, and through a source that is itself allowed", async () => {
  const sources = await readSources();
  const planted = (file: string, line: string) => violations(new Map([...sources, [file, `${sources.get(file)!}\n${line}\n`]]));
  for (const line of [
    'import { x } from "../surface/model.js";',
    'import "../surface/model.js";',
    'import type { SurfaceModel } from "../surface/model.js";',
    'export { x } from "../surface/model.js";',
    'export type { SurfaceModel } from "../surface/model.js";',
    'export * from "../surface/model.js";',
    'const loaded = await import("../surface/model.js");',
    'type Seen = import("../surface/model.js").SurfaceModel;'
  ]) assert.deepEqual(planted("modules/effect.ts", line), ["modules/effect.ts -> surface/model.ts"], line);

  const record = 'import type { SurfaceModel } from "../surface/model.js";';
  assert.ok(planted("modules/core.ts", record).includes("modules/effect.ts -> modules/core.ts -> surface/model.ts"));
  const document = 'import type { UjgNode } from "./document.js";';
  assert.ok(planted("errors.ts", document).includes("graph/scope.ts -> errors.ts -> document.ts"));
  const planning = 'export type { Candidate } from "../planner/kernel.js";';
  assert.ok(planted("graph/model.ts", planning).includes("lowering/lower.ts -> graph/model.ts -> planner/kernel.ts"));
  const semantics = 'import type { GraphModel } from "../../graph/model.js";';
  assert.ok(planted("versions/ed/graph.ts", semantics).includes("versions/ed/rules/scenario.ts -> versions/ed/graph.ts -> graph/model.ts"));
});

test("the shared planner never imports a concrete resolver, and resolvers stay independent of operability and executors", async () => {
  const sources = await readSources();
  for (const file of sources.keys()) {
    if (file.startsWith("planner/resolvers/")) {
      for (const target of importsOf(sources, file)) {
        assert.ok(!target.includes("operability") && !target.startsWith("@journey-mesh/executor-") && !target.includes("materialisation"), `${file} imports ${target}`);
      }
      continue;
    }
    if (!file.startsWith("planner/")) continue;
    for (const target of importsOf(sources, file)) assert.ok(!target.startsWith("planner/resolvers/"), `${file} imports ${target}`);
  }
});

test("a resolver reads what the verifier projects for it, never the verifier's own records", async () => {
  const sources = await readSources();
  const verifier = ["realization", "verify", "verify-scenario", "emit", "finalize"].map((name) => `planner/${name}.ts`);
  for (const file of verifier) assert.ok(sources.has(file), `${file} has sources`);
  for (const file of [...sources.keys()].filter((name) => under(name, ["planner/resolvers/"]))) {
    for (const [target, chain] of reach(sources, file)) assert.ok(!verifier.includes(target), chain);
  }
});

test("extension and resolver contracts never expose Scenario expansion or Condition eligibility", async () => {
  const sources = await readSources();
  const circumstances = ["planner/conditions.ts", "planner/authority.ts", "modules/scenario.ts"];
  const contracts = { "extension.ts": [...circumstances, "modules/condition.ts"], "planner/resolver.ts": [...circumstances, "modules/condition.ts"], "planner/members.ts": [...circumstances, "modules/condition.ts"], "planner/kernel.ts": circumstances };
  for (const [file, hidden] of Object.entries(contracts)) {
    for (const target of importsOf(sources, file)) assert.ok(!hidden.includes(target), `${file} imports ${target}`);
  }
});

test("what a resolution lacks and what it did are the planner's: only the planner and its callers name them, and they import nothing that acquires or executes", async () => {
  const sources = await readSources();
  const owned = ["planner/frontier.ts", "planner/history.ts"];
  const callers = (file: string) => file.startsWith("planner/") || ["compile.ts", "plugin.ts", "extension.ts", "acquisition.ts"].includes(file);
  for (const file of sources.keys()) if (!callers(file)) for (const target of importsOf(sources, file)) assert.ok(!owned.includes(target), `${file} imports ${target}`);
  for (const file of owned) {
    for (const target of importsOf(sources, file)) {
      assert.ok(!/operability|materialis|executor|representation\.ts|lowering\/|projections\/|documents?\.ts|versions\//.test(target), `${file} imports ${target}`);
    }
  }
  // The Graph states what is unknown as data of its own vocabulary; it never learns what answers it.
  for (const file of sources.keys()) if (file.startsWith("graph/")) assert.ok(!importsOf(sources, file).some((target) => target.startsWith("planner/") || target === "representation.ts"), file);
});

test("what takes in a recognition is the binding's alone: nothing that plans, lowers or states the Graph reaches it", async () => {
  const sources = await readSources();
  for (const file of sources.keys()) {
    if (under(file, ["graph/", "planner/", "lowering/", "modules/", "surface/", "model/", "projections/", "representation.ts"])) assert.ok(![...reach(sources, file).keys()].includes("acquisition.ts"), file);
  }
  assert.deepEqual([...sources].filter(([, text]) => /from "\.\/acquisition\.js"/.test(text)).map(([file]) => file), ["compile.ts", "plugin.ts"]);
});

test("only what states a movement, or says why it cannot be executed, branches on the rule of a candidate", async () => {
  const sources = await readSources();
  const ruleBranch = /\brule\s*[!=]==?\s*["'`]|switch\s*\((?:\w+\.)?rule\)/;
  const branching = [...sources].filter(([, text]) => ruleBranch.test(text)).map(([file]) => file);
  assert.deepEqual(branching, ["graph/movement.ts", "planner/support.ts"]);
});

test("what a record is associated with is read by its domain, and asked of it everywhere else", async () => {
  // Validation reads documents rather than records, and may not depend on what a domain says about its records.
  const sources = [...await readSources()].filter(([file]) => !file.startsWith("versions/"));
  const owners: Readonly<Record<string, readonly string[]>> = {
    "\\.graphNode\\b": ["surface/model.ts"],
    "\\.entryBindings": ["modules/entry-binding.ts"],
    "subjectKind === \"scenario\"": ["modules/scenario.ts"],
    "subjourneys\\.includes": ["graph/model.ts"],
    "operability:(?:forward|backward)": ["modules/operability.ts"]
  };
  for (const [association, own] of Object.entries(owners)) {
    assert.deepEqual(sources.filter(([, text]) => new RegExp(association).test(text)).map(([file]) => file), own, association);
  }
});
