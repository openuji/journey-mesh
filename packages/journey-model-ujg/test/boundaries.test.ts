// Layer boundaries of the binding, checked on its sources: vocabulary stays at the edge, and each layer imports only
// the layers below it.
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

const imports = (source: string) => [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);

/** For each layer, the layers it must not import. */
const forbidden: Readonly<Record<string, readonly string[]>> = {
  semantics: ["versions/", "planner/", "lowering/", "projections/"],
  planner: ["versions/", "lowering/", "projections/"],
  lowering: ["versions/", "planner/", "semantics/", "projections/"],
  projections: ["versions/", "planner/", "semantics/", "lowering/"]
};

test("semantic, planning, lowering and projection layers never import a version's vocabulary or a higher layer", async () => {
  for (const [layer, banned] of Object.entries(forbidden)) {
    for (const [file, source] of await sources(layer)) {
      for (const target of imports(source)) assert.ok(!banned.some((name) => target.includes(name)), `${file} imports ${target}`);
    }
  }
});

test("Scenario expansion does not depend on the semantic kernel or its rules", async () => {
  const source = (await sources("planner")).get("planner/resolvers/scenario/scenario.ts");
  assert.ok(source, "planner/resolvers/scenario/scenario.ts exists");
  for (const target of imports(source)) assert.ok(!/semantics\/|kernel|rules\//.test(target), `scenario.ts imports ${target}`);
});

test("the shared planner never imports a concrete resolver, and Scenario resolution lives only under resolvers/scenario", async () => {
  const planner = await sources("planner");
  for (const [file, source] of planner) {
    if (file.startsWith("planner/resolvers/")) continue;
    for (const target of imports(source)) assert.ok(!target.includes("resolvers/"), `${file} imports ${target}`);
  }
  for (const name of ["resolve", "policy", "schedule", "scenario"]) assert.ok(!planner.has(`planner/${name}.ts`), `planner/${name}.ts exists`);
});

test("only the semantic kernel dispatches on CandidateRule names; planner and footprint never branch on rule kinds", async () => {
  const ruleBranch = /\.rule\s*[!=]==?\s*["'`]/;
  for (const [file, source] of await sources("planner")) {
    for (const target of imports(source)) assert.ok(!target.includes("semantics/rules/"), `${file} imports ${target}`);
    assert.ok(!ruleBranch.test(source), `${file} dispatches on CandidateRule`);
  }
  const footprintSource = (await sources("semantics")).get("semantics/footprint.ts");
  assert.ok(footprintSource, "semantics/footprint.ts exists");
  assert.ok(!ruleBranch.test(footprintSource), "semantics/footprint.ts dispatches on CandidateRule");
});
