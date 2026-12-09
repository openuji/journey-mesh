import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { stringify } from "yaml";
import { keyboardInputModalityId, nextStopMoveKindId, touchInputModalityId } from "@openuji/journey-execution-model";
import { runSuite, validateSuite } from "../src/index.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const vertex = { id: "task", type: "State" };

/** A transition without a Command, performed through a keyboard or a touch materialization. */
const withoutCommand = {
  id: "open", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "binding", value: "2" },
  transition: { id: "open", from: vertex.id, to: vertex.id }, from: vertex, to: vertex, effects: [],
  materializations: [
    { id: "by-keyboard", transitionId: "open", modality: { id: keyboardInputModalityId },
      steps: [{ id: "tab", kind: "move", moveKind: { id: nextStopMoveKindId, type: "focus" } }] },
    { id: "by-touch", transitionId: "open", modality: { id: touchInputModalityId }, steps: [{ id: "tap", kind: "activation" }] }
  ]
};

async function suite(t: test.TestContext, operations: unknown[], executor: Record<string, unknown>, modalityPreference: string[]) {
  const directory = await mkdtemp(join(tmpdir(), "journey-materialization-only-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "plan.json"), JSON.stringify(operations));
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite",
    model: { use: fixture("plan-model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: executor },
    modalitySelectors: {
      preferred: { use: resolve(root, "packages/journey-modality-selectors/src/plugin.ts"), options: { id: "preferred", modalityPreference } }
    },
    tests: {
      task: {
        services: ["stack"],
        journeys: [{ id: "task", source: "plan.json", select: "task", executor: "web" }],
        inputModes: [{ id: "preferred", journeys: { task: "preferred" } }]
      }
    }
  }));
  return { path, serviceLog: join(directory, "events.jsonl") };
}

const playwright = {
  use: resolve(root, "packages/journey-executor-playwright/src/plugin.ts"),
  client: { use: fixture("example-vendor-web-client"), options: { baseURL: "https://moodle.example" } }
};

test("a transition with a null Command fails at the compile boundary before any service starts", async (t) => {
  const malformed = { ...withoutCommand, surface: null, activation: null };
  const { path, serviceLog } = await suite(t, [malformed], { use: fixture("executor"), options: { name: "web", log: "events.jsonl" } }, [keyboardInputModalityId]);
  const expected = /Journey task: Transition operation open has a null Surface or activation/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(serviceLog), "no service started");
});

test("preflight rejects an input mode whose selected materialization the routed executor does not perform", async (t) => {
  // Playwright performs the keyboard materialization, so the transition as declared passes its own check;
  // the touch materialization an input mode selects is checked against the executor as well.
  const { path, serviceLog } = await suite(t, [withoutCommand], playwright, [touchInputModalityId]);
  const expected = /Transition open: Playwright performs none of its TransitionMaterializations without a Command activation \(urn:openuji:input:touch\)/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(serviceLog), "no service started");
});

test("preflight accepts an input mode whose selected materialization the routed executor performs", async (t) => {
  const { path } = await suite(t, [withoutCommand], playwright, [keyboardInputModalityId]);
  assert.deepEqual(await validateSuite(path), { tests: ["task"] });
});
