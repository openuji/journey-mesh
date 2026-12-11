import assert from "node:assert/strict";
import test from "node:test";

import { scenarioAuthority } from "../src/planner/authority.js";
import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/model/build.js";
import { replay } from "../src/planner/replay.js";
import { scenarioResolver } from "../src/planner/resolvers/scenario/resolve.js";
import { assignmentFor } from "../src/semantics/assignment.js";
import { entryTransitionInstruction, type Candidate, type CandidateFamily, type DiscoveryMoveRule, type ExecutableMoveRule } from "../src/semantics/candidates.js";
import { emptyConfiguration, journeyOccurrence, type Configuration } from "../src/semantics/configuration.js";
import { localFootprint } from "../src/semantics/footprint.js";
import { apply, asKernelView, candidates, createKernel, defaultRules, observableLeaves, permittedMoves, type SemanticKernel } from "../src/semantics/kernel.js";
import { activateRoot, exitJourney, replaceVertex } from "../src/semantics/scope.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";

const model = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url)));
const start = () => activateRoot(model, emptyConfiguration, "urn:e:site");
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const at = (entry: string) => {
  const { configuration, occurrence: root } = start();
  return replaceVertex(model, configuration, root, { vertex: "urn:s:page", selection: new Map([["urn:j:body", entry]]) });
};
const edges = (list: readonly Candidate[]) => list.map((item) => `${item.edge}${item.supported ? "" : "!"}`);
const leaves = (configuration: Configuration) => observableLeaves(configuration).map((item) => item.vertex).sort();
const take = (configuration: Configuration, edge: string) => apply(model, configuration, candidates(model, configuration).find((item) => item.edge === edge)!);

test("candidates cover every active occurrence, supported or not, in a stable frozen order", () => {
  const { configuration } = start();
  assert.deepEqual(edges(candidates(model, configuration)), ["urn:t:close", "urn:t:adjacent!", "urn:t:finish", "urn:ct:help", "urn:t:open-menu"]);
  assert.deepEqual(candidates(model, configuration), candidates(model, configuration));
  assert.ok(Object.isFrozen(candidates(model, configuration)) && Object.isFrozen(candidates(model, configuration)[0]));
  const composition = candidates(model, configuration).find((item) => item.rule === "composition")!;
  assert.equal(composition.targetJourney, occurrence(configuration, "urn:j:body").id);
});

test("shared discovery follows installed rules on each evaluation and only the requested rule for a footprint", () => {
  const ordinary = defaultRules.find(item => item.rule === "transition")!;
  const adjacent = defaultRules.find(item => item.rule === "adjacent")!;
  const family = ordinary.candidates;
  assert.ok(typeof family !== "function" && family === adjacent.candidates);
  const passes: string[][] = [];
  const observed: CandidateFamily = {
    discover(model, configuration, offers) {
      passes.push(Object.keys(offers));
      family.discover(model, configuration, offers);
    }
  };
  const shared = { ...ordinary, candidates: observed };
  const config = start().configuration;
  const kernel = createKernel(model, [shared, { ...adjacent, candidates: observed }]);
  const offered = kernel.candidates(config);
  assert.deepEqual(kernel.candidates(config), offered);
  assert.deepEqual(passes, [[ordinary.rule, adjacent.rule], [ordinary.rule, adjacent.rule]]);
  assert.deepEqual(offered, candidates(model, config).filter(item => item.rule === ordinary.rule || item.rule === adjacent.rule));
  const move = offered.find(item => item.supported)!;
  assert.deepEqual(kernel.footprint(config, move), createKernel(model).footprint(config, move));
  assert.deepEqual(passes[2], [move.rule]);

  // A replacement with its own provider exclusively owns the slot, even on the same configuration.
  const replaced = createKernel(model, [shared, { ...adjacent, candidates: () => [] }]);
  assert.deepEqual(replaced.candidates(config), offered.filter(item => item.rule === ordinary.rule));
  assert.deepEqual(passes.slice(3), [[ordinary.rule]]);
});

test("a child exit without a continuation leaves its siblings; a continuation is required and leaves the whole scope", () => {
  const { configuration } = start();
  const finished = take(configuration, "urn:t:finish");
  assert.deepEqual(leaves(finished), ["urn:s:home"]);
  const site = occurrence(finished, "urn:j:site").id;
  const required = candidates(model, finished).filter((item) => item.source === site && item.required);
  assert.deepEqual(required.map((item) => `${item.rule} ${item.edge}`), ["exit-continuation urn:t:leave-on-done"]);
  const left = apply(model, finished, required[0]);
  assert.deepEqual(leaves(left), ["urn:s:leave"]);
  assert.equal(left.composites.size, 0);
});

test("a continuation into the same composite with a selected entry renews every child", () => {
  const help = at("urn:e:body-help");
  const retried = take(help, "urn:t:retry");
  const again = take(retried, "urn:t:again");
  assert.deepEqual(leaves(again), ["urn:s:home", "urn:s:second"]);
  assert.notEqual(occurrence(again, "urn:j:header").id, occurrence(help, "urn:j:header").id);
});

test("nested continuations remove only the scope each one leaves", () => {
  const wizard = at("urn:e:body-wizard");
  const stepped = take(wizard, "urn:t:step-done");
  assert.deepEqual(leaves(stepped), ["urn:s:home"]);
  const bodyDone = take(stepped, "urn:t:wizard-done");
  assert.equal(occurrence(bodyDone, "urn:j:steps"), undefined);
  assert.equal(occurrence(bodyDone, "urn:j:body").status, "exited");
  assert.deepEqual(leaves(bodyDone), ["urn:s:home"]);
  assert.deepEqual(leaves(take(bodyDone, "urn:t:leave-on-done")), ["urn:s:leave"]);
});

test("required exit continuations pend at one source: the exit that triggers them is taken before any other can happen", () => {
  const pendingAt = (configuration: Configuration) =>
    [...new Set(permittedMoves(model, configuration).filter((item) => item.required).map((item) => journeyOccurrence(configuration, item.source).journey))];
  const wizard = at("urn:e:body-wizard");
  assert.deepEqual(pendingAt(wizard), []);
  // urn:j:steps exits: only its continuation in urn:j:body is permitted, so no other Journey can exit meanwhile.
  const stepped = take(wizard, "urn:t:step-done");
  assert.deepEqual(pendingAt(stepped), ["urn:j:body"]);
  assert.deepEqual(permittedMoves(model, stepped).map((item) => item.edge), ["urn:t:wizard-done"]);
  // Taking it exits urn:j:body and removes the wizard with urn:j:steps: the one pending source moves up to urn:j:site.
  const bodyDone = take(stepped, "urn:t:wizard-done");
  assert.deepEqual(pendingAt(bodyDone), ["urn:j:site"]);
  assert.deepEqual(permittedMoves(model, bodyDone).map((item) => item.edge), ["urn:t:leave-on-done"]);
  assert.deepEqual(pendingAt(take(bodyDone, "urn:t:leave-on-done")), []);

  // A rule offering required movements at two sources at once fails closed instead of choosing an order.
  const twoSources: DiscoveryMoveRule = {
    rule: "state-collection",
    executable: false,
    candidates: (_ujg, configuration) => [...configuration.journeys.values()]
      .filter((item) => item.journey === "urn:j:header" || item.journey === "urn:j:body")
      .map((item) => ({
        rule: "state-collection", edge: `urn:t:required-${item.journey}`, source: item.id, sourceVertex: item.vertexOccurrence,
        conditionSets: [], required: true, supported: false, reason: "test-only required movement"
      })),
    footprint: localFootprint
  };
  const kernel = createKernel(model, [...defaultRules.filter((item) => item.rule !== "state-collection"), twoSources]);
  assert.throws(
    () => kernel.permittedMoves(wizard),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && /pending at several sources .*; they have no defined order/.test(error.message)
  );
});

test("applying a stale, unsupported or deferred candidate fails at the kernel boundary", () => {
  const { configuration } = start();
  const finish = candidates(model, configuration).find((item) => item.edge === "urn:t:finish")!;
  const after = apply(model, configuration, finish);
  assert.throws(() => apply(model, after, finish), /not offered by the current configuration/);
  assert.throws(() => apply(model, configuration, candidates(model, configuration).find((item) => item.rule === "adjacent")!), /not supported/);
  // While a required exit continuation is pending, optional sibling moves are deferred from permittedMoves and rejected by apply.
  const openMenu = candidates(model, after).find((item) => item.edge === "urn:t:open-menu")!;
  assert.equal(openMenu.supported, true);
  assert.deepEqual(permittedMoves(model, after).map((item) => item.edge), ["urn:t:leave-on-done"]);
  assert.throws(() => apply(model, after, openMenu), /not permitted while the required exit continuation urn:t:leave-on-done is pending/);
});

test("architectural extensibility: a test-only MoveRule inherits central movement invariants and runs through Scenario and replay unchanged", async () => {
  type Json = Record<string, unknown>;
  const doc = withActor(observable(await readFixture(new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url))), "urn:j:site");
  (doc["@context"] as string[]).push("https://ujg.specs.openuji.org/ed/ns/scenario.context.jsonld");
  const site = doc.nodes.find((node) => node.id === "urn:j:site")!;
  const body = doc.nodes.find((node) => node.id === "urn:j:body")!;
  const footer = doc.nodes.find((node) => node.id === "urn:j:footer")!;
  (site.transitions as Json[]).push({ id: "urn:adj:leave-page", type: "AdjacentTransition", from: "urn:s:page", to: "urn:s:away" });
  (body.transitions as Json[]).push(
    { id: "urn:adj:from-body", type: "AdjacentTransition", from: "urn:s:alt", to: "urn:s:after-local" },
    { id: "urn:adj:from-suspended", type: "AdjacentTransition", from: "urn:s:home-local", to: "urn:s:alt" }
  );
  (footer.transitions as Json[]).push({ id: "urn:adj:footer-slide", type: "AdjacentTransition", from: "urn:s:footer", to: "urn:s:footer-1" });
  doc.nodes.push(
    { id: "urn:scenario:adj", type: "Scenario" },
    { id: "urn:step:adj", type: "Step", scenario: "urn:scenario:adj", subject: "urn:s:page" }
  );
  const extended = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));

  // Strictly test-only rule with zero invocation, suspension or continuation logic.
  const testAdjacentRule: ExecutableMoveRule = {
    rule: "adjacent",
    executable: true,
    candidates(ujg, configuration) {
      return [...configuration.journeys.values()].filter((item) => item.status === "active").flatMap((item) =>
        ujg.journeys.get(item.journey)!.transitions.flatMap((edge): Candidate[] => {
          const transition = ujg.transitions.get(edge)!;
          if (transition.kind !== "adjacent" || transition.from !== item.vertex) return [];
          return [{
            rule: "adjacent", edge, source: item.id, sourceVertex: item.vertexOccurrence, direction: "forward",
            target: transition.to, conditionSets: [], required: false, supported: true
          }];
        })
      );
    },
    movement: (_ujg, _configuration, candidate) => ({ kind: "enter", occurrence: candidate.source, vertex: candidate.target! }),
    instruction(_ujg, configuration, candidate) {
      const source = journeyOccurrence(configuration, candidate.source);
      return { instruction: { kind: "transition", transition: candidate.edge }, occurrence: source.id, entry: source.entry };
    }
  };

  const customKernel = createKernel(extended, [...defaultRules.filter((item) => item.rule !== "adjacent"), testAdjacentRule]);
  const view = asKernelView(customKernel);

  // 1. Shared invariants apply automatically to the new rule.
  const openedPage = view.open({ entry: "urn:e:site" });
  const duringDialog = view.apply(openedPage, view.permittedMoves(openedPage).find((item) => item.edge === "urn:inv:share")!);

  const adjLeave = view.candidates(duringDialog).find((item) => item.edge === "urn:adj:leave-page")!;
  assert.equal(adjLeave.supported, true, "retention denies permission, not support");
  assert.equal(customKernel.denialFor(duringDialog, adjLeave)?.kind, "constraint", "a parent move of a retained CompositeState is centrally blocked");

  const adjSlide = view.candidates(duringDialog).find((item) => item.edge === "urn:adj:footer-slide")!;
  assert.equal(adjSlide.supported, true, "unrelated sibling move stays available");
  assert.deepEqual(view.permittedMoves(duringDialog).map((item) => item.edge), ["urn:adj:footer-slide", "urn:t:close"]);
  assert.throws(() => view.apply(duringDialog, adjLeave), /not permitted while invocation urn:inv:share \(o\d+\) is active/);

  // Suspended source offers no moves from the new rule either.
  const withLocal = view.open({ entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-with-local" } });
  assert.ok(view.candidates(withLocal).some((item) => item.edge === "urn:adj:from-suspended"));
  const suspendedLocal = view.apply(withLocal, view.permittedMoves(withLocal).find((item) => item.edge === "urn:inv:share")!);
  assert.ok(!view.candidates(suspendedLocal).some((item) => item.edge === "urn:adj:from-suspended"));

  // Pending required continuation defers and rejects the new rule automatically.
  const exitFooterPage = view.open({ entry: "urn:e:site", select: { "urn:j:footer": "urn:e:footer-exit" } });
  const footerExited = exitJourney(exitFooterPage, occurrence(exitFooterPage, "urn:j:footer").id, "urn:x:footer-done");
  const atAltExited = replaceVertex(extended, footerExited, occurrence(footerExited, "urn:j:body").id, { vertex: "urn:s:alt" });
  const deferredAdj = view.candidates(atAltExited).find((item) => item.edge === "urn:adj:from-body")!;
  assert.ok(!view.permittedMoves(atAltExited).some((item) => item.edge === "urn:adj:from-body"));
  assert.throws(() => view.apply(atAltExited, deferredAdj), /not permitted while the required exit continuation urn:t:footer-left is pending/);

  // 2. Unchanged Scenario resolver and unchanged replay resolve and validate the new rule end to end.
  const proposals = scenarioResolver().resolve({ model: extended, kernel: view, selection: "urn:scenario:adj" });
  const replayed = replay(extended, { name: "scenario" }, proposals, customKernel, scenarioAuthority(extended, "urn:scenario:adj"));
  const moveEdges = replayed.instructions
    .filter((item) => item.instruction.kind !== "state")
    .map((item) => item.instruction.kind === "state" ? "" : item.instruction.transition);
  assert.deepEqual(moveEdges, ["urn:inv:share", "urn:t:close", "urn:adj:footer-slide"]);
});

test("unified suspension: rule-declared ScopeConstraint governs both movement and checkpoint observations until discharged", async () => {
  type Json = Record<string, unknown>;
  const doc = withActor(observable(await readFixture(new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url))), "urn:j:site");
  const pageState = (doc.nodes.find((node) => node.id === "urn:j:site")!.states as Json[]).find((state) => state.id === "urn:s:page")!;
  // Add a third unrelated sibling (urn:j:other) to verify observations only hide suspended stays, not deferred siblings.
  (pageState.subjourneys as string[]).push("urn:j:other");
  const modelWithThree = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));

  // Strictly test-only rule declaring a ScopeConstraint without using `invokedFrom`:
  // while footer sits at urn:s:footer-0, footer owns the active scope and body is suspended; moving footer discharges it.
  const testLockRule: DiscoveryMoveRule = {
    rule: "state-collection",
    executable: false,
    candidates: () => [],
    footprint: localFootprint,
    constraints(configuration) {
      const footer = [...configuration.journeys.values()].find((item) => item.journey === "urn:j:footer" && item.vertex === "urn:s:footer-0");
      const body = [...configuration.journeys.values()].find((item) => item.journey === "urn:j:body");
      if (!footer || !body) return [];
      return [Object.freeze({ scope: footer.id, suspended: Object.freeze([body.vertexOccurrence]), retained: [], description: "test lock" })];
    }
  };

  const lockKernel = createKernel(modelWithThree, [...defaultRules.filter((item) => item.rule !== "state-collection"), testLockRule]);
  const openPage = { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-with-local", "urn:j:footer": "urn:e:footer-active" }, session: tester } as const;
  const started = lockKernel.open(openPage);
  const body = occurrence(started, "urn:j:body");
  const footer = occurrence(started, "urn:j:footer");

  // Movement and observation both derive suspension from the rule's ScopeConstraint.
  assert.deepEqual(lockKernel.candidates(started).filter((item) => item.source === body.id), []);
  assert.deepEqual(lockKernel.permittedMoves(started).map((item) => item.edge), ["urn:t:footer-step", "urn:t:other-close"]);
  assert.deepEqual(lockKernel.observableLeaves(started).map((item) => item.vertex).sort(), ["urn:s:footer-0", "urn:s:other"]);

  // Ending before the synthetic constraint is discharged is rejected by replay.
  assert.throws(
    () => replay(modelWithThree, { name: "probe" }, [{ name: "unfinished", steps: [{ open: openPage }] }], lockKernel),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && /ends while test lock is active/.test(error.message)
  );

  // Taking urn:t:footer-step discharges the constraint: checkpoint 0 omits suspended body (keeping unrelated sibling other),
  // and checkpoint 1 observes body again alongside footer-1 and other.
  const replayed = replay(
    modelWithThree,
    { name: "probe" },
    [{ name: "discharged", steps: [{ open: openPage }, { move: { rule: "transition", edge: "urn:t:footer-step", source: footer.id }, session: tester }] }],
    lockKernel
  );
  const observedAt = (index: number) => replayed.instructions
    .filter((item) => item.checkpoint === index && item.instruction.kind === "state")
    .map((item) => (item.instruction as { vertex: string }).vertex).sort();
  assert.deepEqual(observedAt(0), ["urn:s:footer-0", "urn:s:other"]);
  assert.deepEqual(observedAt(1), ["urn:s:footer-1", "urn:s:home-local", "urn:s:other"]);
});

test("architectural extensibility: a test-only MoveRule reusing the depart primitive gets the shared lifecycle and compiles unchanged", async () => {
  // Strictly test-only rule: its own candidates and a `depart` intent, with no scope, cancellation or footprint logic.
  const testOutgoingRule: ExecutableMoveRule = {
    rule: "entry-transition",
    executable: true,
    candidates(ujg, configuration) {
      return [...configuration.journeys.values()].filter((item) => item.status === "active").flatMap((item) => {
        const vertex = ujg.vertices.get(item.vertex);
        if (vertex?.kind !== "state") return [];
        return vertex.toEntryTransitions
          .map((id) => ujg.entryTransitions.get(id)!)
          .filter((edge) => edge.kind === "outgoing" && edge.toEntry !== undefined && edge.command !== undefined)
          .map((edge): Candidate => ({
            rule: "entry-transition", edge: edge.id, source: item.id, sourceVertex: item.vertexOccurrence,
            toEntry: edge.toEntry, target: ujg.entries.get(edge.toEntry!)!.state, command: edge.command,
            conditionSets: [], required: false, supported: true
          }));
      });
    },
    movement: (_ujg, _configuration, candidate) => ({ kind: "depart", occurrence: candidate.source, entry: candidate.toEntry }),
    instruction: entryTransitionInstruction
  };
  const rules = [...defaultRules.filter((item) => item.rule !== "entry-transition"), testOutgoingRule];

  // It compiles through the unchanged Scenario resolver, replay and lowering exactly as the production rule does.
  const navigation = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/executable/outgoing-navigation.yamlld", import.meta.url)));
  const lowered = (kernel: SemanticKernel) => {
    const proposals = scenarioResolver().resolve({ model: navigation, kernel: asKernelView(kernel), selection: "urn:scenario:checkout" });
    return replay(navigation, { name: "scenario" }, proposals, kernel, scenarioAuthority(navigation, "urn:scenario:checkout"))
      .instructions.map((item, sequence) => lowerStep(navigation, item.instruction, {
        sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references
      }));
  };
  const operations = lowered(createKernel(navigation, rules));
  assert.deepEqual(operations, lowered(createKernel(navigation)));
  assert.ok(operations.some((operation) => operation.kind === "transition" && operation.transition.id === "urn:out:checkout"));

  // Inside an invocation it inherits cancellation and the whole departed footprint from the shared calculation.
  const invocation = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url)));
  const kernel = createKernel(invocation, rules);
  const opened = kernel.open({ entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-outgoing" } });
  const dialog = kernel.apply(opened, kernel.permittedMoves(opened).find((item) => item.edge === "urn:inv:outgoing")!);
  const escape = kernel.candidates(dialog).find((item) => item.edge === "urn:out:escape")!;
  assert.deepEqual([...kernel.footprint(dialog, escape).writes].sort(), [...dialog.journeys.keys()].sort());
  assert.deepEqual([...kernel.apply(dialog, escape).journeys.values()].map((item) => item.journey), ["urn:j:other"]);
});

test("assignment follows the actual ancestry and keeps conflict diagnostics", async () => {
  const document = (await import("../src/text.js")).readUjgText(await (await import("node:fs/promises")).readFile(new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url), "utf8")) as { "@context": string[]; nodes: Record<string, unknown>[] };
  document["@context"].push("https://ujg.specs.openuji.org/ed/ns/surface.context.jsonld");
  document.nodes.push({ id: "urn:tp:web", type: "Touchpoint", journeys: ["urn:j:header"] }, { id: "urn:p:alice", type: "Persona", touchpoints: ["urn:tp:web"] });
  const assigned = buildUjgModel(await loadUjgDocumentGraph(document as never));
  const { configuration } = activateRoot(assigned, emptyConfiguration, "urn:e:site");
  assert.deepEqual(assignmentFor(assigned, configuration, [occurrence(configuration, "urn:j:header").id]), { personaId: "urn:p:alice", touchpointId: "urn:tp:web" });
  assert.throws(() => assignmentFor(assigned, configuration, [occurrence(configuration, "urn:j:body").id]), /No persona\/touchpoint assignment for urn:j:body/);
  document.nodes.push({ id: "urn:tp:app", type: "Touchpoint", journeys: ["urn:j:site"] }, { id: "urn:p:bob", type: "Persona", touchpoints: ["urn:tp:app"] });
  const conflicting = buildUjgModel(await loadUjgDocumentGraph(document as never));
  const conflict = activateRoot(conflicting, emptyConfiguration, "urn:e:site").configuration;
  assert.throws(() => assignmentFor(conflicting, conflict, [occurrence(conflict, "urn:j:header").id]), /Conflicting persona\/touchpoint assignment/);
});
