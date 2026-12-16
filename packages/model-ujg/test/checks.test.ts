// Stage 6b core check-provider tests: replay records moves with proposalIndex, sessionInstance and post-move
// checkpoint index; providers read a frozen path, cannot change operations, and invalid references fail naming the provider.
import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { candidateRef, ujgModelExtension, type CheckProvider, type ProposedStep, type Resolver } from "../src/extension.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { asKernelView, createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { dialogSelect, followEdges, websiteSelect, withSelect } from "./support/resolvers.js";

const dialogUrl = new URL("./fixtures/ed/executable/dialog.yamlld", import.meta.url);
const websiteUrl = new URL("./fixtures/ed/executable/website.yamlld", import.meta.url);
const semanticsUrl = new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url);

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);

test("check providers cannot alter operations; omitting checks or returning [] yields byte-identical plans", async () => {
  const baseline = await compileUjgJourneyPlan(dialogUrl, withSelect(dialogSelect));
  assert.equal("checks" in baseline, false);

  const emptyProvider: CheckProvider = { checks: () => [] };
  const withEmpty = await compileUjgJourneyPlan(dialogUrl, {
    ...withSelect(dialogSelect),
    checks: ["test/empty"],
    checkProviders: { "test/empty": emptyProvider }
  });
  assert.deepEqual(withEmpty, baseline);
  assert.equal("checks" in withEmpty, false);

  let sawFrozen = false;
  const declaringProvider: CheckProvider = {
    checks(path) {
      sawFrozen = Object.isFrozen(path) && Object.isFrozen(path.moves) && Object.isFrozen(path.moves[0]);
      assert.throws(() => { (path.moves as unknown[]).push({}); }, TypeError);
      const close = path.moves.find((move) => move.invocationReturn !== undefined)!;
      const open = path.moves.find((move) => move.edge === close.invocationReturn!.edge)!;
      return [{ kind: "urn:check:sample", after: close.ref, target: open.ref, label: "Return check" }];
    }
  };
  const withCheck = await compileUjgJourneyPlan(dialogUrl, {
    ...withSelect(dialogSelect),
    checks: ["test/sample"],
    checkProviders: { "test/sample": declaringProvider }
  });
  assert.equal(sawFrozen, true);
  assert.deepEqual(withCheck.operations, baseline.operations);
  assert.deepEqual(withCheck.source, baseline.source);
  assert.equal(withCheck.checks?.length, 1);
  assert.equal(withCheck.checks![0]!.kind, "urn:check:sample");
  assert.equal(withCheck.checks![0]!.at, baseline.operations[4]!.id);
  assert.equal(withCheck.checks![0]!.target, baseline.operations[1]!.id);
  assert.equal(withCheck.checks![0]!.label, "Return check");
  assert.equal(withCheck.checks![0]!.source?.references?.checkProvider, "test/sample");
});

test("multiple selected providers produce distinct deterministic check IDs in selection order", async () => {
  const make = (kind: string): CheckProvider => ({
    checks(path) {
      const last = path.moves.at(-1)!;
      return [{ kind, after: last.ref }];
    }
  });
  const plan = await compileUjgJourneyPlan(dialogUrl, {
    ...withSelect(dialogSelect),
    checks: ["ext/first", "ext/second"],
    checkProviders: { "ext/first": make("urn:check:alpha"), "ext/second": make("urn:check:beta") }
  });
  assert.equal(plan.checks?.length, 2);
  assert.notEqual(plan.checks![0]!.id, plan.checks![1]!.id);
  assert.match(plan.checks![0]!.id, /:check:000:alpha$/);
  assert.match(plan.checks![1]!.id, /:check:001:beta$/);
});

test("unknown moves, missing checkpoints, invalid provider returns, and provider exceptions fail naming the provider", async () => {
  const runWith = (name: string, provider: CheckProvider, url: URL | UjgDocument = dialogUrl) =>
    compileUjgJourneyPlan(url, { ...withSelect(dialogSelect), checks: [name], checkProviders: { [name]: provider } });

  await assert.rejects(
    runWith("bad/after", { checks: () => [{ kind: "urn:check:a", after: "m99" }] }),
    unsupported(/Check provider bad\/after: unknown move m99/)
  );
  await assert.rejects(
    runWith("bad/target", { checks: (path) => [{ kind: "urn:check:a", after: path.moves[0]!.ref, target: "m99" }] }),
    unsupported(/Check provider bad\/target: unknown target move m99/)
  );
  await assert.rejects(
    runWith("bad/return", { checks: () => "not-an-array" as never }),
    unsupported(/Check provider bad\/return: checks\(\) must return an array/)
  );
  await assert.rejects(
    runWith("bad/key", { checks: (path) => [{ kind: "urn:check:a", after: path.moves[0]!.ref, extra: true } as never] }),
    unsupported(/Check provider bad\/key: checks\[0\] has unknown property extra/)
  );
  await assert.rejects(
    runWith("bad/throw", { checks: () => { throw new Error("unmatched return"); } }),
    unsupported(/Check provider bad\/throw: unmatched return/)
  );
  await assert.rejects(
    compileUjgJourneyPlan(dialogUrl, { ...withSelect(dialogSelect), checks: ["missing/provider"], checkProviders: {} }),
    unsupported(/Unknown check provider missing\/provider; available: none/)
  );
  await assert.rejects(
    compileUjgJourneyPlan(dialogUrl, { ...withSelect(dialogSelect), checks: ["dup/a", "dup/a"], checkProviders: { "dup/a": { checks: () => [] } } }),
    unsupported(/Duplicate check provider dup\/a/)
  );

  // Move ending at a root JourneyExit leaves zero observable leaves -> no following checkpoint.
  const rootExitDoc = withActor(observable({
    "@context": [
      "https://ujg.specs.openuji.org/ed/ns/core.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/graph.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/surface.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/observability.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/operability.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/l10n.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/entry-binding.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/scenario.context.jsonld"
    ],
    id: "urn:doc:root-exit",
    type: "UJGDocument",
    nodes: [
      {
        id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
        entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:only" }],
        states: [{ id: "urn:s:only", type: "State", label: "Only" }],
        exits: [{ id: "urn:x:done", type: "JourneyExit", label: "Done" }],
        transitions: [{ id: "urn:t:finish", type: "Transition", from: "urn:s:only", to: "urn:x:done", command: "urn:c:finish" }]
      },
      { id: "urn:c:finish", type: "Command", label: "Finish" }
    ]
  }), "urn:j:root");
  await assert.rejects(
    compileUjgJourneyPlan(rootExitDoc as unknown as UjgDocument, {
      ...followEdges({ entry: "urn:e:root", session: tester }, ["urn:t:finish"]),
      checks: ["bad/empty-checkpoint"],
      checkProviders: { "bad/empty-checkpoint": { checks: (path) => [{ kind: "urn:check:a", after: path.moves[0]!.ref }] } }
    }),
    unsupported(/Check provider bad\/empty-checkpoint: move m0 \(urn:t:finish\) has no following state checkpoint/)
  );
});

test("mandatory continuations and multi-leaf checkpoints bind PlanCheck.at to the final state of the first stable checkpoint", async () => {
  // Multi-leaf checkpoint: open-category enters category, and an explicit observe adds retained navigation to the same checkpoint.
  const websitePlan = await compileUjgJourneyPlan(websiteUrl, {
    ...withSelect([websiteSelect[0], { observe: "urn:state:navigation" }, websiteSelect[1]]),
    checks: ["test/last"],
    checkProviders: { "test/last": { checks: (path) => [{ kind: "urn:check:multi", after: path.moves[0]!.ref }] } }
  });
  const firstMoveIdx = websitePlan.operations.findIndex((op) => op.kind === "transition");
  assert.equal(websitePlan.operations[firstMoveIdx + 1]!.kind, "state");
  assert.equal(websitePlan.operations[firstMoveIdx + 2]!.kind, "state");
  assert.equal(websitePlan.operations[firstMoveIdx + 3]!.kind, "transition");
  // Final state of that first checkpoint after move 0 is firstMoveIdx + 2.
  assert.equal(websitePlan.checks![0]!.at, websitePlan.operations[firstMoveIdx + 2]!.id);

  // Mandatory exit continuation returning from invocation (wizard-exit) binds to the post-continuation checkpoint.
  const doc = withActor(observable(await readFixture(semanticsUrl)), "urn:j:site");
  const open = { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-wizard-exit" }, session: tester };
  const wizardPlan = await compileUjgJourneyPlan(doc as unknown as UjgDocument, {
    ...followEdges(open, ["urn:inv:wizard-exit", "urn:t:step-done", "urn:t:dlg-to-exit"]),
    checks: ["test/cont"],
    checkProviders: {
      "test/cont": {
        checks(path) {
          const ret = path.moves.find((move) => move.invocationReturn !== undefined)!;
          const inv = path.moves.find((move) => move.edge === ret.invocationReturn!.edge)!;
          return [{ kind: "urn:check:wizard", after: ret.ref, target: inv.ref }];
        }
      }
    }
  });
  const lastOp = wizardPlan.operations.at(-1)!;
  assert.equal(lastOp.kind, "state");
  assert.equal(wizardPlan.checks![0]!.at, lastOp.id);
  const invOp = wizardPlan.operations.find((op) => op.kind === "transition" && op.transition.id === "urn:inv:wizard-exit")!;
  assert.equal(wizardPlan.checks![0]!.target, invOp.id);
});

test("replay tracks unique proposalIndex and monotonic sessionInstance across proposals and session reopenings", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(dialogUrl));
  const session = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const makeProposal = (name: string): Resolver => ({
    name: "reopen",
    resolve({ kernel }) {
      const runCycle = (): ProposedStep[] => {
        const open = { entry: "urn:entry:app", session };
        let configuration = kernel.open(open);
        const invoke = kernel.candidates(configuration).find((item) => item.edge === "urn:inv:open-share")!;
        configuration = kernel.apply(configuration, invoke);
        const close = kernel.candidates(configuration).find((item) => item.edge === "urn:t:close")!;
        return [{ open }, { move: candidateRef(invoke), session }, { move: candidateRef(close), session }];
      };
      // Two proposals sharing the SAME name, and the first proposal reopens the session twice.
      return [
        { name, steps: [...runCycle(), ...runCycle()] },
        { name, steps: runCycle() }
      ];
    }
  });
  const proposals = makeProposal("same-name").resolve({ model, kernel: asKernelView(createKernel(model)) });
  const replayed = replay(model, { name: "reopen" }, proposals);
  assert.equal(replayed.moves.length, 6);
  assert.deepEqual(replayed.moves.map((move) => move.proposalIndex), [0, 0, 0, 0, 1, 1]);
  assert.deepEqual(replayed.moves.map((move) => move.sessionInstance), [1, 1, 2, 2, 3, 3]);
});

test("ujgModelExtension contract validates checks alongside resolvers", () => {
  const provider: CheckProvider = { checks: () => [] };
  const valid = ujgModelExtension.parse!({ checks: { restore: provider } });
  assert.equal(valid.checks?.restore, provider);
  assert.throws(() => ujgModelExtension.parse!({ checks: "bad" }), /checks must be an object/);
  assert.throws(() => ujgModelExtension.parse!({ checks: { "a/b": provider } }), /contain no "\/"/);
  assert.throws(() => ujgModelExtension.parse!({ checks: { bad: {} } }), /must have a checks function/);
  assert.throws(() => ujgModelExtension.parse!({ unknown: {} }), /it may declare resolvers or checks/);
});
