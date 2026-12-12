// Layer boundaries of the binding, checked on its sources: vocabulary stays at the edge, each layer imports only
// the layers below it, and Scenario Condition resolution never crosses into the semantic kernel or extensions (D19).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const src = new URL("../src/", import.meta.url);

async function sources(layer: string): Promise<Map<string, string>> {
  const files = await readdir(new URL(`${layer}/`, src), { recursive: true }).catch(() => [] as string[]);
  const result = new Map<string, string>();
  for (const file of files.filter((name) => name.endsWith(".ts")).sort()) result.set(`${layer}/${file}`, await readFile(new URL(`${layer}/${file}`, src), "utf8"));
  return result;
}

const imports = (source: string) => [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]!);

/** For each layer, the layers it must not import. */
const forbidden: Readonly<Record<string, readonly string[]>> = {
  model: ["semantics/", "planner/", "lowering/", "projections/"],
  semantics: ["versions/", "planner/", "lowering/", "projections/", "model/scenario"],
  planner: ["versions/", "lowering/", "projections/"],
  lowering: ["versions/", "planner/", "semantics/", "projections/"],
  projections: ["versions/", "planner/", "semantics/", "lowering/"]
};

test("model, semantic, planning, lowering and projection layers never import a forbidden or higher layer", async () => {
  for (const [layer, banned] of Object.entries(forbidden)) {
    for (const [file, source] of await sources(layer)) {
      for (const target of imports(source)) assert.ok(!banned.some((name) => target.includes(name)), `${file} imports ${target}`);
    }
  }
});

test("pure Scenario expansion lives in model/scenario.ts and depends on neither vocabulary nor semantics/planner", async () => {
  const source = (await sources("model")).get("model/scenario.ts");
  assert.ok(source, "model/scenario.ts exists");
  for (const target of imports(source)) {
    assert.ok(!/versions\/|semantics\/|planner\/|lowering\/|projections\/|kernel|rules\//.test(target), `model/scenario.ts imports ${target}`);
  }
  const planner = await sources("planner");
  assert.ok(!planner.has("planner/resolvers/scenario/scenario.ts"), "old scenario.ts path removed");
});

test("the shared planner never imports a concrete resolver, and Scenario resolution lives only under resolvers/scenario", async () => {
  const planner = await sources("planner");
  for (const [file, source] of planner) {
    if (file.startsWith("planner/resolvers/")) continue;
    for (const target of imports(source)) assert.ok(!target.includes("resolvers/"), `${file} imports ${target}`);
  }
  for (const name of ["resolve", "policy", "schedule", "scenario"]) assert.ok(!planner.has(`planner/${name}.ts`), `planner/${name}.ts exists`);
});

test("extension and resolver contracts never expose Scenario expansion or Condition eligibility (D19)", async () => {
  const extensionSource = await readFile(new URL("extension.ts", src), "utf8");
  const resolverSource = (await sources("planner")).get("planner/resolver.ts");
  const kernelSource = (await sources("semantics")).get("semantics/kernel.ts");
  assert.ok(resolverSource && kernelSource);
  for (const [name, source] of [["extension.ts", extensionSource], ["planner/resolver.ts", resolverSource], ["semantics/kernel.ts", kernelSource]] as const) {
    for (const target of imports(source)) {
      assert.ok(!/conditions\.js|scenario\.js|authority\.js/.test(target), `${name} imports ${target}`);
    }
  }
});

test("only the semantic kernel dispatches on CandidateRule names; planner, footprint and lifecycle never branch on rule kinds", async () => {
  const ruleBranch = /\.rule\s*[!=]==?\s*["'`]/;
  for (const [file, source] of await sources("planner")) {
    for (const target of imports(source)) assert.ok(!target.includes("semantics/rules/"), `${file} imports ${target}`);
    assert.ok(!ruleBranch.test(source), `${file} dispatches on CandidateRule`);
  }
  const structural = new Map([...await sources("graph"), ...await sources("semantics")]);
  for (const file of ["graph/footprint.ts", "semantics/lifecycle.ts"]) {
    const source = structural.get(file);
    assert.ok(source, `${file} exists`);
    for (const target of imports(source)) assert.ok(!target.includes("rules/"), `${file} imports ${target}`);
    assert.ok(!ruleBranch.test(source), `${file} dispatches on CandidateRule`);
  }
});


test("structural Graph primitives depend only on Graph definitions and the shared error contract", async () => {
  const graph = await sources("graph");
  assert.ok(graph.size > 0, "Graph sources exist");
  for (const [file, source] of graph) {
    for (const target of imports(source)) {
      assert.ok(target.startsWith("./") || target === "../errors.js", `${file} imports ${target}`);
    }
  }
});
