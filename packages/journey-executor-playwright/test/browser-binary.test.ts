import assert from "node:assert/strict";
import test from "node:test";
import { withResourceScope, type JourneyPlan, type ResourceScopeSettlement } from "@openuji/journey-runner";
import { ensureChromiumInstalled } from "../src/browser-binary.js";
import { playwrightExecutor } from "../src/index.js";

/** The body must complete: a scope whose body failed fails the test with the original error. */
async function completed<T>(settlement: Promise<ResourceScopeSettlement<T>>): Promise<ResourceScopeSettlement<T>> {
  const result = await settlement;
  if (result.kind === "failed") throw result.error;
  return result;
}

test("ensureChromiumInstalled resolves Chromium's CLI entry and is safe to call repeatedly", async () => {
  // This environment's Chromium build is already installed (the workspace's
  // own prerequisites step ensures it), so this exercises the cache-hit path
  // for real; a cache miss would run the identical `playwright install
  // chromium` command the former manual README step already documented.
  await assert.doesNotReject(ensureChromiumInstalled());
  await assert.doesNotReject(ensureChromiumInstalled());
});

test("the default browser path (no supplied browser/browserType) provisions Chromium and launches", async () => {
  // Every other test in this package supplies browser or browserType
  // directly, bypassing launchBrowser()/ensureChromiumInstalled() entirely —
  // this is the only coverage of the path real examples actually use.
  const client = Object.freeze({
    name: "client",
    resolveEntry: () => Object.freeze({ kind: "url" as const, url: "about:blank" }),
    resolveTransitionValue: () => undefined
  });
  const settlement = await completed(withResourceScope({}, async (resources) => {
    const execution = playwrightExecutor({ client }).createSession({
      resources,
      context: { runId: "run", executionId: "chromium-provisioning", inputMode: { id: "inputMode" }, plan: { id: "plan", operations: [] } as unknown as JourneyPlan }
    });
    await execution.start();
  }));
  assert.deepEqual(settlement.disposition, { kind: "released" }, "the launched browser is closed with the scope");
});
