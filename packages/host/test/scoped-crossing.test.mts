import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test, { after, before } from "node:test";
import type { Browser } from "playwright";
import { routedExecutor, runJourney, type JourneyExecutor } from "@journey-mesh/runner";
import { playwrightExecutor, parsePlaywrightKeyboard } from "../../executor-playwright/src/index.js";
import { keyboardOnlyModalitySelector } from "../../modality-selectors/src/index.js";
import { objective, formOf, optionsOf, shortcut } from "../../focus/test/support/concrete-inspection.js";
import { file } from "../../model-ujg/test/support/concrete-browser.js";
import { crossing } from "./fixtures/scoped-crossing.js";

const { chromium } = createRequire(new URL("../../executor-playwright/package.json", import.meta.url))("playwright") as typeof import("playwright");
let browser: Browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const inputModes = [keyboardOnlyModalitySelector()];

async function execute(layout: "L1" | "L2", mode: string) {
  const plan = crossing(layout);
  const url = new URL("./fixtures/scoped-files.html", import.meta.url);
  url.search = new URLSearchParams({ layout, mode }).toString();
  const gestures: string[] = [], focused: (string | null)[] = [];
  const executor = playwrightExecutor({ browser, assertionTimeoutMs: 900,
    keyboard: parsePlaywrightKeyboard({ moves: { "operability:nextItem": "ArrowDown", "operability:previousItem": "ArrowUp" } }),
    client: { name: "files", instanceAttributes: { scope: "data-scope", surface: "data-surface" },
      resolveEntry: () => ({ kind: "url", url: url.href }), resolveTransitionValue: () => undefined },
    executionObservers: [{ name: "browser-evidence",
      onAction(action) { if (action.gesture) gestures.push(action.gesture); },
      async observeOperation(observation) {
        if (observation.stage === "state-asserted") focused.push(await observation.locator.getAttribute("id"));
      }
    }]
  });
  const result = await runJourney({ plan, executor, inputModes });
  return { plan, result, gestures, focused };
}

for (const layout of ["L1", "L2"] as const) {
  test(`${layout} reaches the focused Options of main File C by the authored key`, async () => {
    const { plan, result, gestures, focused } = await execute(layout, "correct");
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(focused, ["main-B", "main-C"]);
    assert.deepEqual(gestures, [layout === "L1" ? "ArrowDown" : "ArrowUp"]);
    assert.deepEqual(result.evidence.executions[0].operations.map(op => op.outcome.kind), ["passed", "passed", "passed"]);
    assert.ok(Object.isFrozen(plan.operations[2].scopedFocus!.path[1]));
    const dump = new URL(`./fixtures/scoped-crossing-${layout}.json`, import.meta.url);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.operations)), JSON.parse(await readFile(dump, "utf8")));
  });
}

for (const [mode, failedAt, evidence] of [
  ["stalled", 1, /focus did not move/],
  ["wrong-member", 2, /observed .*main\/actions\/A/],
  ["ambiguous", 2, /ambiguous scoped focus/],
  ["other", 2, /observed .*other\/actions\/C/],
  ["wrong-start", 0, /observed .*main\/actions\/A/],
  ["wrong-object", 0, /observed .*urn:surface:rename/]
] as const) {
  test(`L1 rejects ${mode} at operation ${failedAt}`, async () => {
    const { result, gestures } = await execute("L1", mode);
    assert.equal(result.ok, false);
    const operations = result.evidence.executions[0].operations;
    assert.equal(operations.length, failedAt + 1);
    const outcome = operations[failedAt].outcome;
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error.message, evidence);
    assert.equal(gestures.length, failedAt === 0 ? 0 : 1);
  });
}

test("unadvertised executors reject scoped expectations before any acquisition, including routed children", async () => {
  const calls: string[] = [];
  const unsupported: JourneyExecutor = { name: "abstract only", createSession() { calls.push("session"); throw new Error("unexpected session"); } };
  for (const executor of [unsupported, routedExecutor(() => unsupported)]) {
    const result = await runJourney({ plan: crossing("L1"), executor, inputModes, environment: { setup() { calls.push("setup"); } } });
    assert.equal(result.ok, false);
    assert.match(result.errors[0].message, /cannot verify scoped focus/);
  }
  assert.deepEqual(calls, []);
});

test("invocation return, re-entry and child-exit continuations remain inspection-only", () => {
  for (const request of [objective("done", formOf("C"), optionsOf("C")), objective("self", shortcut("B"), shortcut("B")),
    objective("continue", file("B"), file("C"))]) {
    assert.throws(() => crossing("L1", request), /requires a single selected adjacent crossing/);
  }
});
