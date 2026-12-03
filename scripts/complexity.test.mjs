import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { analyzeComplexity, checkComplexity, complexityLimits } from "./complexity.mjs";

async function workspace(t, files, baseline) {
  const root = await mkdtemp(join(tmpdir(), "complexity-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }
  const baselinePath = join(root, "complexity-baseline.json");
  if (baseline !== undefined) await writeFile(baselinePath, JSON.stringify(baseline, null, 2));
  return { root, baselinePath };
}

function complexBody(branches) {
  return Array.from({ length: branches }, (_, index) => `  if (x === ${index}) return ${index};`).join("\n");
}

test("enforces cyclomatic complexity limits with ratcheted baselines and justified exceptions", async (t) => {
  const source = [
    `export function ok(x: number): number {\n${complexBody(complexityLimits.complexity - 1)}\n  return -1;\n}`,
    `export function tooComplex(x: number): number {\n${complexBody(complexityLimits.complexity)}\n  return -1;\n}`
  ].join("\n\n");
  const key = "packages/demo/src/index.ts#tooComplex";

  const withoutBaseline = await workspace(t, { "packages/demo/src/index.ts": source }, {});
  const initial = await checkComplexity(withoutBaseline.root, withoutBaseline.baselinePath);
  assert.equal(initial.violations.length, 1);
  assert.match(initial.violations[0], /tooComplex: complexity is 13 \(limit 12\)/);

  const justified = await workspace(t, { "packages/demo/src/index.ts": source }, {
    [key]: { complexity: 13, reason: "Documented exception for state machine dispatch." }
  });
  assert.deepEqual((await checkComplexity(justified.root, justified.baselinePath)).violations, []);

  const regressed = await workspace(t, {
    "packages/demo/src/index.ts": `export function tooComplex(x: number): number {\n${complexBody(complexityLimits.complexity + 1)}\n  return -1;\n}`
  }, { [key]: { complexity: 13 } });
  assert.match((await checkComplexity(regressed.root, regressed.baselinePath)).violations[0], /complexity is 14 \(limit 13\)/);

  const tightened = await workspace(t, { "packages/demo/src/index.ts": source }, { [key]: { complexity: 15 } });
  assert.match((await checkComplexity(tightened.root, tightened.baselinePath)).violations[0], /improved to 13 \(baseline 15\)/);

  const stale = await workspace(t, { "packages/demo/src/index.ts": "export const simple = () => 1;\n" }, {
    [key]: { complexity: 13 }
  });
  assert.match((await checkComplexity(stale.root, stale.baselinePath)).violations[0], /stale baseline entry/);
});

test("uses line-number-independent structural keys for anonymous callbacks", async (t) => {
  const body = `export function transform(items: number[]) {\n  return items.map((x) => {\n${complexBody(complexityLimits.complexity)}\n    return x;\n  });\n}\n`;
  const key = "packages/demo/src/index.ts#transform.<callback:map>";
  const baseline = { [key]: { complexity: complexityLimits.complexity + 1 } };

  const original = await workspace(t, { "packages/demo/src/index.ts": body }, baseline);
  assert.deepEqual((await checkComplexity(original.root, original.baselinePath)).violations, []);

  // Adding leading comments or imports shifts line numbers without altering structural identity.
  const shifted = await workspace(t, {
    "packages/demo/src/index.ts": `// added header\n// another comment\n\n\n${body}`
  }, baseline);
  const result = await checkComplexity(shifted.root, shifted.baselinePath);
  assert.deepEqual(result.violations, []);
  assert.equal(result.offenders.get(key)?.complexity, complexityLimits.complexity + 1);
});

test("reports nesting depth and function length as advisory warnings and allows boolean parameters", async (t) => {
  const longLines = Array.from({ length: complexityLimits.lines + 5 }, (_, index) => `  const v${index} = ${index};`).join("\n");
  const source = [
    `export function setVisibility(element: string, visible: boolean, force = false): string {`,
    `  return visible || force ? element : "";`,
    `}`,
    `export function deeplyNested(items: number[]) {`,
    `  for (const a of items) {`,
    `    for (const b of items) {`,
    `      for (const c of items) {`,
    `        if (a + b + c > 0) return true;`,
    `      }`,
    `    }`,
    `  }`,
    `  return false;`,
    `}`,
    `export function elseIfChain(x: number): number {`,
    `  if (x === 1) return 1;`,
    `  else if (x === 2) return 2;`,
    `  else if (x === 3) return 3;`,
    `  else if (x === 4) return 4;`,
    `  return 0;`,
    `}`,
    `export function longLifecycle(): number {\n${longLines}\n  return v0;\n}`
  ].join("\n");

  const fixture = await workspace(t, { "packages/demo/src/index.ts": source }, {});
  const offenders = await analyzeComplexity(fixture.root);
  assert.equal(offenders.has("packages/demo/src/index.ts#setVisibility"), false);
  assert.equal(offenders.has("packages/demo/src/index.ts#elseIfChain"), false);
  assert.equal(offenders.get("packages/demo/src/index.ts#deeplyNested")?.depth, 4);
  assert.ok((offenders.get("packages/demo/src/index.ts#longLifecycle")?.lines ?? 0) > complexityLimits.lines);

  const { violations, warnings } = await checkComplexity(fixture.root, fixture.baselinePath);
  assert.deepEqual(violations, []);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some((warning) => warning.includes("deeplyNested: depth is 4")));
  assert.ok(warnings.some((warning) => warning.includes("longLifecycle: lines is")));
});
