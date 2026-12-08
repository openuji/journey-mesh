// Enforce strict isolation inside @openuji/journey-focus:
// - kind.ts and index.ts carry no runtime imports of UJG or Playwright
// - extension / provider know UJG only, never Playwright or the observer
// - observer / focus-observer know Playwright `/observation` only, never UJG or the extension
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const src = new URL("../src/", import.meta.url);
const read = (name: string) => readFile(new URL(name, src), "utf8");
const imports = (source: string) => [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);

test("kind.ts and index.ts stay dependency-free with zero coupling between extension and observer", async () => {
  assert.deepEqual(imports(await read("kind.ts")), []);
  assert.deepEqual(imports(await read("index.ts")), ["./kind.js"]);
});

test("compile-side extension and provider never import Playwright or observer modules", async () => {
  for (const file of ["provider.ts", "extension.ts", "invocations.ts", "search.ts"]) {
    for (const target of imports(await read(file))) {
      assert.ok(!target.includes("playwright"), `${file} imports ${target}`);
      assert.ok(!target.includes("observer"), `${file} imports ${target}`);
    }
  }
});

test("run-side observer never imports UJG or extension modules, and imports Playwright only via /observation", async () => {
  for (const file of ["focus-observer.ts", "observer.ts"]) {
    for (const target of imports(await read(file))) {
      assert.ok(!target.includes("journey-model-"), `${file} imports ${target}`);
      assert.ok(!target.includes("provider") && !target.includes("extension"), `${file} imports ${target}`);
      if (target.includes("journey-executor-playwright")) {
        assert.equal(target, "@openuji/journey-executor-playwright/observation", `${file} must import Playwright only via /observation`);
      }
    }
  }
});
