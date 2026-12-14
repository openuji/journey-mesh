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
  { within: "model/model.ts", only: modules.map(pathOf) },
  { within: "versions/ed/build.ts", only: [...documentEdge, "versions/ed/rules/", "model/model.ts", ...modules.map(pathOf)] }
];

/** Raw documents and their vocabulary, which nothing past the document edge reads. */
const documents = ["document.ts", "versions/"];
/** What the sources under each layer must not depend on, directly or not. */
const forbidden: Readonly<Record<string, readonly string[]>> = {
  "model/": [...documents, "semantics/", "planner/", "lowering/", "projections/"],
  "semantics/": [...documents, "planner/", "lowering/", "projections/", "model/scenario.ts"],
  "planner/": [...documents, "lowering/", "projections/"],
  "lowering/": [...documents, "planner/", "semantics/", "projections/"],
  "projections/": [...documents, "planner/", "semantics/", "lowering/"]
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
  for (const { within } of boundaries.filter((item) => !item.within.startsWith("versions/ed/rules/"))) {
    assert.ok([...sources.keys()].some((file) => under(file, [within])), `${within} has sources`);
  }
  assert.deepEqual(violations(sources), []);
});

test("the document tests of a domain load the document edge and the records, never planning or execution", async () => {
  const sources = await readSources("./");
  const layers = Object.keys(forbidden).filter((layer) => layer !== "model/").map((layer) => `src/${layer}`);
  for (const domain of modules) {
    const file = `test/document/${domain}.test.ts`;
    assert.ok(sources.has(file), `${domain} has document tests`);
    for (const [target, chain] of reach(sources, file)) assert.ok(!under(target, layers), chain);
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
  assert.ok(planted("errors.ts", document).includes("semantics/scope.ts -> errors.ts -> document.ts"));
  const semantics = 'import type { GraphModel } from "../../graph/model.js";';
  assert.ok(planted("versions/ed/graph.ts", semantics).includes("versions/ed/rules/scenario.ts -> versions/ed/graph.ts -> graph/model.ts"));
});

test("pure Scenario expansion depends on neither vocabulary nor semantics or planning", async () => {
  const sources = await readSources();
  assert.ok(sources.has("model/scenario.ts"));
  for (const [target, chain] of reach(sources, "model/scenario.ts")) assert.ok(under(target, ["model/model.ts", ...modules.map(pathOf), ...everywhere]), chain);
});

test("the shared planner never imports a concrete resolver", async () => {
  const sources = await readSources();
  for (const file of sources.keys()) {
    if (!file.startsWith("planner/") || file.startsWith("planner/resolvers/")) continue;
    for (const target of importsOf(sources, file)) assert.ok(!target.startsWith("planner/resolvers/"), `${file} imports ${target}`);
  }
});

test("extension and resolver contracts never expose Scenario expansion or Condition eligibility", async () => {
  const sources = await readSources();
  for (const file of ["extension.ts", "planner/resolver.ts", "semantics/kernel.ts"]) {
    for (const target of importsOf(sources, file)) assert.ok(!["planner/conditions.ts", "planner/authority.ts", "model/scenario.ts"].includes(target), `${file} imports ${target}`);
  }
});

test("only the semantic kernel dispatches on CandidateRule names; planner, footprint and lifecycle never branch on rule kinds", async () => {
  const sources = await readSources();
  const ruleBranch = /\.rule\s*[!=]==?\s*["'`]/;
  for (const file of [...sources.keys()].filter((name) => name.startsWith("planner/") || ["semantics/footprint.ts", "semantics/lifecycle.ts"].includes(name))) {
    for (const target of importsOf(sources, file)) assert.ok(!target.startsWith("semantics/rules/"), `${file} imports ${target}`);
    assert.ok(!ruleBranch.test(sources.get(file)!), `${file} dispatches on CandidateRule`);
  }
});
