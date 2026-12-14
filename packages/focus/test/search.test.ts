import assert from "node:assert/strict";
import test from "node:test";

import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "@journey-mesh/model-ujg";
import { journeyPath, type Configuration, type KernelView, type ModelView, type OpenRef, type ResolvedMove } from "@journey-mesh/model-ujg/extension";

import { buildUjgModel } from "../../model-ujg/src/versions/ed/build.js";
import { asKernelView, createKernel } from "../../model-ujg/src/semantics/kernel.js";
import { findPath, searchKey, type PathResult, type SearchLimits } from "../src/search.js";

type Frame = Readonly<{ model: ModelView; kernel: KernelView }>;
type Node = Record<string, unknown>;

const fixtures = new URL("../../model-ujg/test/fixtures/ed/", import.meta.url);
const context = ["core", "graph"].map((module) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`);
const documentOf = (nodes: readonly Node[]) => ({ "@context": context, id: "urn:search", type: "UJGDocument", nodes }) as unknown as UjgDocument;

async function frameOf(source: URL | UjgDocument): Promise<Frame> {
  const model = buildUjgModel(await loadUjgDocumentGraph(source));
  return { model, kernel: asKernelView(createKernel(model)) };
}

const session = Object.freeze({ personaId: "urn:persona:test", touchpointId: "urn:touchpoint:test" });
const roomy: SearchLimits = { maxDepth: 32, maxConfigurations: 512 };
const search = (frame: Frame, open: OpenRef, isTarget: (step: ResolvedMove) => boolean, limits = roomy) =>
  findPath(frame, { open, session }, isTarget, limits);

const takes = (edge: string) => (step: ResolvedMove) => step.candidate.edge === edge;
const enters = (vertex: string) => (step: ResolvedMove) => step.candidate.target === vertex;
const returns = (invocation: string, edge: string) => (step: ResolvedMove) => step.candidate.edge === edge && step.invocationReturn?.edge === invocation;

function witnessOf(result: PathResult): readonly string[] {
  assert.ok("found" in result, `expected a witness, got ${JSON.stringify(result)}`);
  return result.found.flatMap((step) => ("move" in step ? [step.move.edge] : []));
}

function missOf(result: PathResult): Extract<PathResult, { blocked: unknown }> {
  assert.ok("blocked" in result, `expected no witness, got ${JSON.stringify(result)}`);
  return result;
}

const command = (id: string) => ({ id, type: "Command" });
const flow = (id: string, entry: string, states: readonly Node[], transitions: readonly Node[] = [], extra: Node = {}) =>
  ({ id, type: "Journey", entries: [{ id: entry, type: "JourneyEntry", state: states[0]!.id }], states, transitions, ...extra });
const state = (id: string, extra: Node = {}) => ({ id, type: "State", ...extra });
const move = (id: string, from: string, to: string) => ({ id, type: "Transition", from, to, command: "urn:c:go" });

const dialogs = await frameOf(new URL("executable/dialogs.yamlld", fixtures));
const app: OpenRef = { entry: "urn:entry:app" };

test("findPath reaches a State, a Transition, and a return, and stops right after the target once nothing is pending", () => {
  const found = search(dialogs, app, enters("urn:state:details"));
  assert.ok("found" in found);
  assert.deepEqual(found.found[0], { open: { entry: "urn:entry:app", session } });
  assert.ok(found.found.slice(1).every((step) => "move" in step && step.session === session));
  assert.deepEqual(witnessOf(found), ["urn:t:open-details"]);
  assert.deepEqual(witnessOf(search(dialogs, app, takes("urn:t:share-save"))), ["urn:inv:share", "urn:t:share-save"]);
  assert.deepEqual(witnessOf(search(dialogs, app, returns("urn:inv:share", "urn:t:share-close"))), ["urn:inv:share", "urn:t:share-close"]);
  assert.deepEqual(witnessOf(search(dialogs, app, returns("urn:inv:settings", "urn:t:settings-done"))), ["urn:t:open-details", "urn:inv:settings", "urn:t:settings-done"]);
});

test("a target inside an invocation is followed by the shortest return, so no witness ends with an open invocation", () => {
  assert.deepEqual(witnessOf(search(dialogs, app, takes("urn:t:share-advanced"))), ["urn:inv:share", "urn:t:share-advanced", "urn:t:share-discard"]);
});

test("a child exit target is followed by its required continuation", async () => {
  const continuation = await frameOf(new URL("executable/continuation.yamlld", fixtures));
  assert.deepEqual(witnessOf(search(continuation, { entry: "urn:e:app" }, takes("urn:t:go"))), ["urn:t:go", "urn:t:to-wizard"]);
});

test("a sibling CompositionTransition is a move of the whole frame, and the Header stays current", async () => {
  const header = await frameOf(new URL("executable/header.yamlld", fixtures));
  const seen: ResolvedMove[] = [];
  const target = (step: ResolvedMove) => {
    const hit = step.candidate.target === "urn:state:category";
    if (hit) seen.push(step);
    return hit;
  };
  assert.deepEqual(witnessOf(search(header, { entry: "urn:entry:page" }, target)), ["urn:ct:open-category"]);
  assert.ok(seen[0]!.retained.some((id) => journeyPath(seen[0]!.after, id) === "urn:journey:site / urn:journey:header"));
});

test("a witness runs through a sibling selection, a chain of required continuations and a return by continuation", async () => {
  const moves = await frameOf(new URL("semantics/moves.yamlld", fixtures));
  const site = { entry: "urn:e:site" };
  assert.deepEqual(witnessOf(search(moves, site, takes("urn:t:retry"))), ["urn:ct:help", "urn:t:retry", "urn:t:again"]);
  const wizard = { ...site, select: { "urn:j:body": "urn:e:body-wizard" } };
  assert.deepEqual(witnessOf(search(moves, wizard, takes("urn:t:step-done"))), ["urn:t:step-done", "urn:t:wizard-done", "urn:t:leave-on-done"]);
  const invocations = await frameOf(new URL("semantics/invocation.yamlld", fixtures));
  const dialog = { ...site, select: { "urn:j:body": "urn:e:body-wizard-exit" } };
  assert.deepEqual(witnessOf(search(invocations, dialog, returns("urn:inv:wizard-exit", "urn:t:dlg-to-exit"))),
    ["urn:inv:wizard-exit", "urn:t:step-done", "urn:t:dlg-to-exit"]);
});

test("the visited key carries whether the target was taken: an earlier unmatched path to the same configuration does not hide it", async () => {
  const frame = await frameOf(documentOf([
    flow("urn:j:flow", "urn:e:flow", [state("urn:s:start"), state("urn:s:end")], [move("urn:t:a", "urn:s:start", "urn:s:end"), move("urn:t:b", "urn:s:start", "urn:s:end")]),
    command("urn:c:go")
  ]));
  assert.deepEqual(witnessOf(search(frame, { entry: "urn:e:flow" }, takes("urn:t:b"))), ["urn:t:b"]);
});

test("the visited key carries the invoking edge: two InvokingTransitions into one Journey are different configurations", async () => {
  const invoke = (id: string) => ({ id, type: "InvokingTransition", toEntry: "urn:e:dialog", command: "urn:c:go" });
  const frame = await frameOf(documentOf([
    flow("urn:j:page", "urn:e:page", [state("urn:s:page", { toEntryTransitions: [invoke("urn:inv:a"), invoke("urn:inv:b")] })]),
    flow("urn:j:dialog", "urn:e:dialog", [state("urn:s:dialog")], [move("urn:t:close", "urn:s:dialog", "urn:x:closed")], { exits: [{ id: "urn:x:closed", type: "JourneyExit" }] }),
    command("urn:c:go")
  ]));
  assert.deepEqual(witnessOf(search(frame, { entry: "urn:e:page" }, returns("urn:inv:b", "urn:t:close"))), ["urn:inv:b", "urn:t:close"]);
});

test("the visited key ignores identities: a fresh invocation or a fresh stay reproduces the key it had before", () => {
  const { kernel } = dialogs;
  const take = (configuration: Configuration, edge: string) => kernel.apply(configuration, kernel.permittedMoves(configuration).find((item) => item.edge === edge)!);
  const dialogOf = (configuration: Configuration) => [...configuration.journeys.values()].find((item) => item.journey === "urn:journey:share")!;
  const opened = kernel.open(app);
  const invoked = take(opened, "urn:inv:share");
  const again = take(take(invoked, "urn:t:share-close"), "urn:inv:share");
  const back = take(take(invoked, "urn:t:share-advanced"), "urn:t:share-back");
  assert.equal(searchKey(take(invoked, "urn:t:share-close"), false), searchKey(opened, false));
  assert.equal(searchKey(again, false), searchKey(invoked, false));
  assert.notEqual(dialogOf(again).id, dialogOf(invoked).id);
  assert.equal(searchKey(back, false), searchKey(invoked, false));
  assert.notEqual(dialogOf(back).vertexOccurrence, dialogOf(invoked).vertexOccurrence);
  assert.notEqual(searchKey(invoked, true), searchKey(invoked, false));
});

test("the visited key refuses a configuration with one Journey path current twice", () => {
  const occurrence = (id: string) => ({ id, journey: "urn:j:flow", entry: "urn:e:flow", vertex: "urn:s:start", vertexOccurrence: `${id}-stay`, status: "active" as const });
  const duplicated: Configuration = { journeys: new Map([["o1", occurrence("o1")], ["o2", occurrence("o2")]]), composites: new Map(), next: 3 };
  assert.throws(() => searchKey(duplicated, false), (error: unknown) =>
    error instanceof UjgCompileError && error.code === "unsupported-feature" && /Journey path urn:j:flow is current twice/.test(error.message));
});

test("a supported move that apply rejects as unsupported is a blocker, the search goes on, and other errors propagate", async () => {
  const frame = await frameOf(documentOf([
    flow("urn:j:page", "urn:e:page", [state("urn:s:page"), { id: "urn:s:comp", type: "CompositeState", label: "Composite", subjourneys: ["urn:j:child"] }, state("urn:s:ok")],
      [move("urn:t:a", "urn:s:page", "urn:s:comp"), move("urn:t:b", "urn:s:page", "urn:s:ok")]),
    { id: "urn:j:child", type: "Journey", entries: [{ id: "urn:e:one", type: "JourneyEntry", state: "urn:s:one" }, { id: "urn:e:two", type: "JourneyEntry", state: "urn:s:two" }], states: [state("urn:s:one"), state("urn:s:two")] },
    command("urn:c:go")
  ]));
  const open = { entry: "urn:e:page" };
  assert.equal(frame.kernel.permittedMoves(frame.kernel.open(open)).find((item) => item.edge === "urn:t:a")?.supported, true);
  assert.deepEqual(witnessOf(search(frame, open, enters("urn:s:ok"))), ["urn:t:b"]);

  const miss = missOf(search(frame, open, takes("urn:t:a")));
  assert.deepEqual(miss.truncated, []);
  assert.equal(miss.blocked.length, 1);
  assert.deepEqual({ ...miss.blocked[0], detail: undefined }, { edge: "urn:t:a", source: "urn:j:page", kind: "unsupported", detail: undefined });
  assert.match(miss.blocked[0]!.detail, /^urn:j:child: no entry is selected, and it has no defaultEntry and more than one entry$/);

  const failing: Frame = { ...frame, kernel: { ...frame.kernel, apply: () => { throw new TypeError("not a supported-subset limit"); } } };
  assert.throws(() => search(failing, open, enters("urn:s:ok")), TypeError);
});

test("ties between equally short witnesses go to the smaller edge IRI, not to the kernel's order or the document's", async () => {
  const nodes = [
    flow("urn:j:root", "urn:e:root", [{ id: "urn:s:root", type: "CompositeState", label: "Root", subjourneys: ["urn:j:a", "urn:j:b"] }]),
    flow("urn:j:a", "urn:e:a", [state("urn:s:a1"), state("urn:s:a2")], [move("urn:t:zz", "urn:s:a1", "urn:s:a2")]),
    flow("urn:j:b", "urn:e:b", [state("urn:s:b1"), state("urn:s:b2")], [move("urn:t:aa", "urn:s:b1", "urn:s:b2")]),
    command("urn:c:go")
  ];
  const either = (step: ResolvedMove) => step.candidate.edge === "urn:t:zz" || step.candidate.edge === "urn:t:aa";
  const frame = await frameOf(documentOf(nodes));
  assert.deepEqual(frame.kernel.permittedMoves(frame.kernel.open({ entry: "urn:e:root" })).map((item) => item.edge), ["urn:t:zz", "urn:t:aa"]);
  assert.deepEqual(witnessOf(search(frame, { entry: "urn:e:root" }, either)), ["urn:t:aa"]);
  const shuffled = await frameOf(documentOf([...nodes].reverse()));
  assert.deepEqual(witnessOf(search(shuffled, { entry: "urn:e:root" }, either)), ["urn:t:aa"]);
});

test("maxDepth counts applied moves: a witness of exactly that length is found, one longer is cut off", () => {
  const target = returns("urn:inv:share", "urn:t:share-discard");
  assert.deepEqual(witnessOf(search(dialogs, app, target, { maxDepth: 3, maxConfigurations: 512 })), ["urn:inv:share", "urn:t:share-advanced", "urn:t:share-discard"]);
  assert.deepEqual(missOf(search(dialogs, app, target, { maxDepth: 2, maxConfigurations: 512 })).truncated, ["depth"]);
});

test("a depth limit counts only when it keeps out a configuration not yet visited", async () => {
  const frame = await frameOf(documentOf([
    flow("urn:j:flow", "urn:e:flow", [state("urn:s:a"), state("urn:s:b")], [move("urn:t:ab", "urn:s:a", "urn:s:b"), move("urn:t:ba", "urn:s:b", "urn:s:a")]),
    command("urn:c:go")
  ]));
  // At depth 1, State b's only move returns to the start's key: the cycle is exhausted, not cut off.
  assert.deepEqual(search(frame, { entry: "urn:e:flow" }, takes("urn:t:none"), { maxDepth: 1, maxConfigurations: 512 }), { blocked: [], truncated: [] });
  assert.deepEqual(missOf(search(frame, { entry: "urn:e:flow" }, takes("urn:t:none"), { maxDepth: 0, maxConfigurations: 512 })).truncated, ["depth"]);
});

test("maxConfigurations bounds distinct visited keys, the start included", () => {
  const target = returns("urn:inv:share", "urn:t:share-close");
  // Keys in breadth-first order: the start, inv:share, t:open-details, then t:share-advanced and t:share-close.
  assert.deepEqual(missOf(search(dialogs, app, target, { maxDepth: 32, maxConfigurations: 1 })).truncated, ["configurations"]);
  assert.deepEqual(missOf(search(dialogs, app, target, { maxDepth: 32, maxConfigurations: 4 })).truncated, ["configurations"]);
  assert.deepEqual(witnessOf(search(dialogs, app, target, { maxDepth: 32, maxConfigurations: 5 })), ["urn:inv:share", "urn:t:share-close"]);
});

test("an exhausted search through the Advanced/Back cycle reports no limit", () => {
  assert.deepEqual(search(dialogs, app, returns("urn:inv:share", "urn:t:settings-done")), { blocked: [], truncated: [] });
});

test("blockers name unsupported candidates with the kernel's reason and denied ones by canonical identity", async () => {
  const frame = await frameOf(new URL("semantics/invocation.yamlld", fixtures));
  const commandless = { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-commandless" } };
  const reason = frame.kernel.candidates(frame.kernel.open(commandless)).find((item) => item.edge === "urn:inv:quiet")!.reason;
  assert.ok(reason);
  assert.deepEqual(missOf(search(frame, commandless, takes("urn:t:none"))).blocked,
    [{ edge: "urn:inv:quiet", source: "urn:j:site / urn:j:body", kind: "unsupported", detail: reason }]);

  // Footer's exit makes the Page continuation required, which defers what Body and Site offer meanwhile.
  const busy = missOf(search(frame, { entry: "urn:e:site", select: { "urn:j:footer": "urn:e:footer-exit" } }, takes("urn:t:none")));
  assert.deepEqual(busy.truncated, []);
  const denied = busy.blocked.filter((item) => item.kind === "denied");
  assert.deepEqual(denied.map((item) => `${item.edge} at ${item.source}`).sort(), ["urn:inv:share at urn:j:site / urn:j:body", "urn:t:footer-left at urn:j:site", "urn:t:leave-page at urn:j:site"]);
  assert.ok(!busy.blocked.some((item) => item.kind === "unsupported" && item.edge === "urn:t:footer-left"), "a retained continuation is supported");
  assert.ok(denied.every((item) => /^not permitted in this configuration \(pending: .+\)$/.test(item.detail)));
});

test("structural path search traverses AdjacentTransitions in both directions, including across invocations, and reports unmaterialized directions as blockers", async () => {
  const mat = (id: string, transition: string, direction: "ujgoperability:forward" | "ujgoperability:backward"): Node => ({
    id, type: "TransitionMaterialization", materializationTransition: transition, materializationDirection: direction,
    materializationModality: "ujgobservability:keyboard",
    materializationSteps: [{ id: `${id}:step`, type: "MoveStep", stepMoveKind: direction === "ujgoperability:forward" ? "ujgoperability:nextStop" : "ujgoperability:previousStop" }]
  });
  const doc = {
    "@context": ["core", "graph", "operability"].map((module) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`),
    id: "urn:search:adj",
    type: "UJGDocument",
    nodes: [
      {
        id: "urn:j:pages", type: "Journey", defaultEntry: "urn:e:page-b",
        entries: [
          { id: "urn:e:page-a", type: "JourneyEntry", state: "urn:s:a" },
          { id: "urn:e:page-b", type: "JourneyEntry", state: "urn:s:b" }
        ],
        states: [
          {
            id: "urn:s:a", type: "State",
            toEntryTransitions: [{ id: "urn:inv:dlg", type: "InvokingTransition", toEntry: "urn:e:dlg", command: "urn:c:go" }]
          },
          { id: "urn:s:b", type: "State" },
          { id: "urn:s:c", type: "State" }
        ],
        transitions: [
          { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
          { id: "urn:adj:bc", type: "AdjacentTransition", from: "urn:s:b", to: "urn:s:c" }
        ]
      },
      {
        id: "urn:j:dlg", type: "Journey", defaultEntry: "urn:e:dlg",
        entries: [{ id: "urn:e:dlg", type: "JourneyEntry", state: "urn:s:d1" }],
        states: [{ id: "urn:s:d1", type: "State" }, { id: "urn:s:d2", type: "State" }],
        exits: [{ id: "urn:x:dlg", type: "JourneyExit" }],
        transitions: [
          { id: "urn:adj:dlg", type: "AdjacentTransition", from: "urn:s:d1", to: "urn:s:d2" },
          { id: "urn:t:dlg-close", type: "Transition", from: "urn:s:d2", to: "urn:x:dlg", command: "urn:c:go" }
        ]
      },
      command("urn:c:go"),
      // urn:adj:ab materialized in both directions; urn:adj:bc materialized backward-only (forward B -> C unsupported); urn:adj:dlg forward-only.
      mat("urn:mat:ab:fwd", "urn:adj:ab", "ujgoperability:forward"),
      mat("urn:mat:ab:bwd", "urn:adj:ab", "ujgoperability:backward"),
      mat("urn:mat:bc:bwd", "urn:adj:bc", "ujgoperability:backward"),
      mat("urn:mat:dlg:fwd", "urn:adj:dlg", "ujgoperability:forward")
    ]
  } as unknown as UjgDocument;
  const frame = await frameOf(doc);

  // Starting at B: crosses adj:ab BACKWARD to A, invokes dialog, crosses adj:dlg FORWARD inside dialog, closes & returns to A.
  const found = search(frame, { entry: "urn:e:page-b" }, returns("urn:inv:dlg", "urn:t:dlg-close"));
  assert.deepEqual(witnessOf(found), ["urn:adj:ab", "urn:inv:dlg", "urn:adj:dlg", "urn:t:dlg-close"]);
  assert.ok("found" in found);
  const firstMove = found.found[1];
  assert.ok(firstMove && "move" in firstMove && firstMove.move.direction === "backward");

  // Starting at B: trying to reach C fails because adj:bc has no forward materialization, reported as an unsupported blocker.
  const missed = missOf(search(frame, { entry: "urn:e:page-b" }, enters("urn:s:c")));
  assert.deepEqual(missed.truncated, []);
  assert.ok(missed.blocked.some((item) => item.edge === "urn:adj:bc" && item.kind === "unsupported" && /operability:forward/.test(item.detail)));
});

test("structural path search takes supported and guarded OutgoingTransitions as fresh roots and reports unsupported ones as blockers", async () => {
  const outgoing = (id: string, toEntry: string, extra: Node = {}) => ({ id, type: "OutgoingTransition", toEntry, command: "urn:c:go", ...extra });
  const frame = await frameOf({
    "@context": ["core", "graph", "condition"].map((module) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`),
    id: "urn:search:outgoing", type: "UJGDocument",
    nodes: [
      flow("urn:j:shop", "urn:e:shop", [state("urn:s:cart", { toEntryTransitions: [
        outgoing("urn:out:sign-in", "urn:e:sign-in", { condition: "urn:cond:signed-out" }),
        { id: "urn:out:help", type: "OutgoingTransition", toEntry: "urn:e:help" }
      ] })]),
      flow("urn:j:sign-in", "urn:e:sign-in", [state("urn:s:sign-in", { toEntryTransitions: [outgoing("urn:out:account", "urn:e:account")] })]),
      flow("urn:j:account", "urn:e:account", [state("urn:s:account")]),
      flow("urn:j:help", "urn:e:help", [state("urn:s:help")]),
      command("urn:c:go"),
      { id: "urn:cond:signed-out", type: "Condition" }
    ]
  } as unknown as UjgDocument);

  // The guard is not interpreted (D19): the guarded edge is one more structural move.
  assert.deepEqual(witnessOf(search(frame, { entry: "urn:e:shop" }, enters("urn:s:account"))), ["urn:out:sign-in", "urn:out:account"]);

  const reason = frame.kernel.candidates(frame.kernel.open({ entry: "urn:e:shop" })).find((item) => item.edge === "urn:out:help")!.reason;
  assert.match(reason ?? "", /^urn:out:help at o\d+: an OutgoingTransition without a Command is not supported$/);
  const missed = missOf(search(frame, { entry: "urn:e:shop" }, enters("urn:s:help")));
  assert.deepEqual(missed.blocked, [{ edge: "urn:out:help", source: "urn:j:shop", kind: "unsupported", detail: reason }]);
});

test("structural path search crosses an invocation cancellation and goes on in the destination", async () => {
  const frame = await frameOf(new URL("semantics/cancellation.yamlld", fixtures));
  const open: OpenRef = { entry: "urn:e:signed-in" };
  assert.deepEqual(witnessOf(search(frame, open, enters("urn:s:signed-out"))), ["urn:inv:settings", "urn:out:sign-out"]);
  // Save taken in the Settings a departure opened is an exit, not a return.
  const saveWithoutReturn = (step: ResolvedMove) => step.candidate.edge === "urn:t:save" && step.invocationReturn === undefined;
  assert.deepEqual(witnessOf(search(frame, open, saveWithoutReturn)), ["urn:inv:settings", "urn:t:privacy", "urn:out:restart-settings", "urn:t:save"]);

  // From two invocations deep.
  const deeper = await frameOf(new URL("semantics/nested-invocation.yamlld", fixtures));
  assert.deepEqual(witnessOf(search(deeper, { entry: "urn:e:account" }, saveWithoutReturn)), ["urn:inv:settings", "urn:inv:confirm", "urn:out:settings", "urn:t:save"]);
});

const invoking = (id: string, toEntry: string) => ({ id, type: "InvokingTransition", toEntry, command: "urn:c:go" });
const closable = (id: string) => ({ exits: [{ id, type: "JourneyExit" }] });
const taken = ({ kernel }: Frame, open: OpenRef, ...edges: string[]) =>
  edges.reduce((configuration, edge) => kernel.apply(configuration, kernel.permittedMoves(configuration).find((item) => item.edge === edge)!), kernel.open(open));

/** Asking asks again: one Journey invoked at any depth, each completing by its own exit. */
const recursive = await frameOf(documentOf([
  flow("urn:j:app", "urn:e:app", [state("urn:s:app", { toEntryTransitions: [invoking("urn:inv:ask", "urn:e:ask")] })]),
  flow("urn:j:ask", "urn:e:ask", [state("urn:s:ask", { toEntryTransitions: [invoking("urn:inv:again", "urn:e:ask")] })],
    [move("urn:t:done", "urn:s:ask", "urn:x:done")], closable("urn:x:done")),
  command("urn:c:go")
]));

test("structural path search completes every invocation around a nested return", async () => {
  const frame = await frameOf(new URL("semantics/nested-invocation.yamlld", fixtures));
  assert.deepEqual(witnessOf(search(frame, { entry: "urn:e:account" }, returns("urn:inv:confirm", "urn:t:accept"))),
    ["urn:inv:settings", "urn:inv:confirm", "urn:t:accept", "urn:t:save"]);
  const nested = search(recursive, { entry: "urn:e:app" }, returns("urn:inv:again", "urn:t:done"));
  assert.deepEqual(witnessOf(nested), ["urn:inv:ask", "urn:inv:again", "urn:t:done", "urn:t:done"]);
  assert.deepEqual(search(recursive, { entry: "urn:e:app" }, returns("urn:inv:again", "urn:t:done")), nested);
});

test("a recursive invocation is explored to a limit, which is reported and never read as unreachability", () => {
  const open = { entry: "urn:e:app" };
  assert.deepEqual(missOf(search(recursive, open, takes("urn:t:none"), { maxDepth: 6, maxConfigurations: 512 })).truncated, ["depth"]);
  assert.deepEqual(missOf(search(recursive, open, takes("urn:t:none"), { maxDepth: 64, maxConfigurations: 6 })).truncated, ["configurations"]);
});

test("the visited key tells recursion depths, an invoker's CompositeState child and containment apart", async () => {
  const frame = await frameOf(new URL("semantics/nested-invocation.yamlld", fixtures));
  const account = { entry: "urn:e:account" };
  const keys = [
    [], ["urn:inv:confirm"], ["urn:inv:confirm", "urn:inv:again"], ["urn:inv:confirm", "urn:inv:again", "urn:inv:again"], ["urn:t:panels", "urn:inv:ask"]
  ].map((edges) => searchKey(taken(frame, account, "urn:inv:settings", ...edges), false));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(searchKey(taken(frame, account, "urn:inv:settings", "urn:inv:confirm", "urn:t:accept", "urn:inv:confirm"), false), keys[1]);

  // One Journey path, "urn:j:a / urn:j:s", reached by invocation and by containment.
  const both = await frameOf(documentOf([
    flow("urn:j:a", "urn:e:a", [state("urn:s:a", { toEntryTransitions: [invoking("urn:inv:s", "urn:e:s")] }), { id: "urn:s:held", type: "CompositeState", label: "Held", subjourneys: ["urn:j:s"] }],
      [move("urn:t:hold", "urn:s:a", "urn:s:held")]),
    flow("urn:j:s", "urn:e:s", [state("urn:s:s")], [move("urn:t:done", "urn:s:s", "urn:x:done")], closable("urn:x:done")),
    command("urn:c:go")
  ]));
  assert.notEqual(searchKey(taken(both, { entry: "urn:e:a" }, "urn:inv:s"), false), searchKey(taken(both, { entry: "urn:e:a" }, "urn:t:hold"), false));
});

test("a return that releases a sibling's deferred continuation ends only after the continuation is taken", async () => {
  const notifications = await frameOf(new URL("executable/account-notifications.yamlld", fixtures));
  const exitedWhileInvoked = (step: ResolvedMove) => step.invocationReturn?.edge === "urn:inv:settings"
    && [...step.before.journeys.values()].some((item) => item.status === "exited");
  assert.deepEqual(witnessOf(search(notifications, { entry: "urn:entry:application" }, exitedWhileInvoked)),
    ["urn:inv:settings", "urn:t:read", "urn:t:clear", "urn:t:close", "urn:t:all-clear"]);
});

test("structural search tells independent invocation branches apart and finds each order of completion", async () => {
  const notifications = await frameOf(new URL("executable/account-notifications.yamlld", fixtures));
  const open = { entry: "urn:entry:application" };
  const keyAfter = (...edges: string[]) => searchKey(taken(notifications, open, ...edges), false);
  assert.equal(keyAfter("urn:inv:settings", "urn:inv:preferences"), keyAfter("urn:inv:preferences", "urn:inv:settings"), "one configuration, reached by either order");
  assert.equal(new Set([keyAfter(), keyAfter("urn:inv:settings"), keyAfter("urn:inv:preferences"), keyAfter("urn:inv:settings", "urn:inv:preferences")]).size, 4);

  const invoked = (step: ResolvedMove, edge: string) => [...step.before.journeys.values()].some((item) => item.invokedFrom?.edge === edge);
  const closesPreferencesAfterSettings = (step: ResolvedMove) => returns("urn:inv:settings", "urn:t:close")(step) && invoked(step, "urn:inv:preferences");
  assert.deepEqual(witnessOf(search(notifications, open, closesPreferencesAfterSettings)), ["urn:inv:preferences", "urn:inv:settings", "urn:t:close", "urn:t:save"]);
  const savesWhileSettings = (step: ResolvedMove) => returns("urn:inv:preferences", "urn:t:save")(step) && invoked(step, "urn:inv:settings");
  // Preferences is complete, so Sign out cancels Settings alone and is the smaller of the two clean ends.
  assert.deepEqual(witnessOf(search(notifications, open, savesWhileSettings)), ["urn:inv:preferences", "urn:inv:settings", "urn:t:save", "urn:out:sign-out"]);
});
