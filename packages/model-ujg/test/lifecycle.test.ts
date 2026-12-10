// A rule states a direct movement; the kernel authorizes it against the Graph and calculates its lifecycle. A statement
// the Graph does not ground, or a supported candidate without a performable one, fails every question alike. What a
// calculation says it writes is what application then changes.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { candidateRef, type OpenRef, type ProposedStep, type SessionKey } from "../src/extension.js";
import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import type { UjgModel } from "../src/model/model.js";
import { replay } from "../src/planner/replay.js";
import type { Candidate, ExecutableMoveRule, MoveRule } from "../src/semantics/candidates.js";
import { invokingSource, type Configuration } from "../src/semantics/configuration.js";
import { createKernel, defaultRules } from "../src/semantics/kernel.js";
import { calculate } from "../src/semantics/lifecycle.js";
import { selectionOf, unauthorized, type Movement } from "../src/semantics/movement.js";
import { find } from "./ed-fixtures.js";
import { observable, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";

type Fixture = Readonly<{ model: UjgModel; session: SessionKey }>;

const fixtures = new URL("./fixtures/ed/", import.meta.url);
const modelOf = async (document: unknown) => buildUjgModel(await loadUjgDocumentGraph(document as UjgDocument));

async function semantic(name: string, change: (document: JsonDocument) => void = () => {}): Promise<Fixture> {
  const document = await readFixture(new URL(`semantics/${name}`, fixtures));
  change(document);
  return { model: await modelOf(withActor(observable(document), "urn:j:site")), session: tester };
}

const entering = Object.freeze({ id: "urn:t:into-page", type: "AdjacentTransition", from: "urn:s:leave", to: "urn:s:page" });
const moves = await semantic("moves.yamlld", (document) => {
  const site = find(document, "urn:j:site") as { entries: unknown[]; transitions: unknown[] };
  site.entries.push({ id: "urn:e:site-leave", type: "JourneyEntry", state: "urn:s:leave" });
  site.transitions.push(entering);
});
const invocation = await semantic("invocation.yamlld");
const navigation: Fixture = {
  model: await modelOf(new URL("executable/outgoing-navigation.yamlld", fixtures)),
  session: { personaId: "urn:persona:shopper", touchpointId: "urn:touchpoint:web" }
};

/** One misstated movement, at the candidate `edge` reached from `open` by taking `path`. */
type Fault = Readonly<{ fixture: Fixture; open: OpenRef; path?: readonly string[]; edge: string; state: ExecutableMoveRule["movement"] }>;

const site: OpenRef = { entry: "urn:e:site" };
const dialogEscape = { fixture: invocation, open: { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-outgoing" } }, path: ["urn:inv:outgoing"], edge: "urn:out:escape" };
const checkout = { fixture: navigation, open: { entry: "urn:entry:catalog" }, edge: "urn:out:checkout" };
const secondBody = new Map([["urn:j:body", "urn:e:body-second"]]);
const occurrenceOf = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;

const faults: Readonly<Record<string, Fault>> = {
  "entering a vertex other than the edge's target": {
    fixture: moves, open: site, edge: "urn:t:open-menu",
    state: (_model, _configuration, { source }) => ({ kind: "enter", occurrence: source, vertex: "urn:s:home" })
  },
  "selecting in the source instead of the sibling": {
    fixture: moves, open: site, edge: "urn:ct:help",
    state: (_model, _configuration, { source }) => ({ kind: "select", occurrence: source, vertex: "urn:s:help", entry: "urn:e:body-help" })
  },
  "selecting the sibling through an entry the edge does not name": {
    fixture: moves, open: site, edge: "urn:ct:help",
    state: (_model, configuration) => ({ kind: "select", occurrence: occurrenceOf(configuration, "urn:j:body").id, vertex: "urn:s:second", entry: "urn:e:body-second" })
  },
  "entering a JourneyExit instead of reaching it": {
    fixture: moves, open: site, edge: "urn:t:finish",
    state: (_model, _configuration, { source }) => ({ kind: "enter", occurrence: source, vertex: "urn:x:body-done", selection: new Map() })
  },
  "exiting to a vertex that is not a JourneyExit": {
    fixture: moves, open: site, edge: "urn:t:open-menu",
    state: (_model, _configuration, { source }) => ({ kind: "exit", occurrence: source, exit: "urn:s:menu" })
  },
  "suspending through an entry the edge does not name": {
    fixture: invocation, open: site, edge: "urn:inv:share",
    state: (_model, _configuration, { source, edge }) => ({ kind: "suspend", occurrence: source, edge, entry: "urn:e:other" })
  },
  "departing an unrelated occurrence": {
    ...dialogEscape,
    state: (_model, configuration, { toEntry }) => ({ kind: "depart", occurrence: occurrenceOf(configuration, "urn:j:footer").id, entry: toEntry })
  },
  "fabricating the completion of an invocation": {
    ...dialogEscape,
    state: (_model, _configuration, { source }) => ({ kind: "exit", occurrence: source, exit: "urn:x:dialog-closed" })
  },
  "selecting a child entry on a Transition without toEntry": {
    fixture: moves, open: site, edge: "urn:t:close",
    state: (_model, _configuration, { source }) => ({ kind: "enter", occurrence: source, vertex: "urn:s:leave", selection: secondBody })
  },
  "selecting a child entry across adjacency into a CompositeState (spec 236)": {
    fixture: moves, open: { entry: "urn:e:site-leave" }, edge: entering.id,
    state: (_model, _configuration, { source }) => ({ kind: "enter", occurrence: source, vertex: "urn:s:page", selection: secondBody })
  },
  "stating nothing for a supported candidate": { ...checkout, state: () => undefined },
  "leaving a supported departure's destination open": {
    ...checkout,
    state: (_model, _configuration, { source }) => ({ kind: "depart", occurrence: source })
  }
};

/** The production rules, except that the candidate `edge` is misstated. */
const misstating = (edge: string, state: ExecutableMoveRule["movement"]): readonly MoveRule[] => defaultRules.map((rule) => rule.executable
  ? { ...rule, movement: (model, configuration, candidate) => (candidate.edge === edge ? state : rule.movement)(model, configuration, candidate) }
  : rule);

/** Where the production kernel stands before the faulted candidate, and the steps that replay the way there. */
function reach({ fixture: { model, session }, open, path = [], edge }: Fault) {
  const kernel = createKernel(model);
  const offered = (configuration: Configuration, wanted: string) => kernel.candidates(configuration).find((item) => item.edge === wanted)!;
  let configuration = kernel.open(open);
  const steps: ProposedStep[] = [{ open: { ...open, session } }];
  for (const taken of path) {
    const candidate = offered(configuration, taken);
    steps.push({ move: candidateRef(candidate), session });
    configuration = kernel.apply(configuration, candidate);
  }
  const candidate = offered(configuration, edge);
  return { configuration, candidate, steps: [...steps, { move: candidateRef(candidate), session }] };
}

function defectMessage({ fixture: { model }, state }: Fault, configuration: Configuration, candidate: Candidate): string {
  const stated = state(model, configuration, candidate);
  const defect = stated ? `the Graph does not ground ${stated.kind} of ${stated.occurrence}` : "a supported candidate has no executable movement";
  return `${candidate.edge} at ${candidate.source}: ${defect}`;
}

for (const [name, fault] of Object.entries(faults)) {
  test(`a binding defect fails every question alike: ${name}`, () => {
    const { model } = fault.fixture;
    const { configuration, candidate, steps } = reach(fault);
    const kernel = createKernel(model, misstating(fault.edge, fault.state));
    const message = defectMessage(fault, configuration, candidate);
    const questions = {
      candidates: () => kernel.candidates(configuration),
      permittedMoves: () => kernel.permittedMoves(configuration),
      footprint: () => kernel.footprint(configuration, candidate),
      denialFor: () => kernel.denialFor(configuration, candidate),
      apply: () => kernel.apply(configuration, candidate),
      replay: () => replay(model, { name: "probe" }, [{ name: "custom", steps }], kernel)
    };
    for (const [question, ask] of Object.entries(questions)) {
      // An internal error, not a diagnostic about the document.
      assert.throws(ask, (error: unknown) => error instanceof Error && !(error instanceof UjgCompileError) && error.message === message, question);
    }
  });
}

test("footprint and application take only a candidate's identity from the caller", () => {
  const kernel = createKernel(moves.model);
  const start = kernel.open(site);
  const offered = (edge: string) => kernel.candidates(start).find((item) => item.edge === edge)!;
  const help = offered("urn:ct:help");
  const { targetJourney, ...noTarget } = help;
  assert.ok(kernel.footprint(start, help).writes.has(targetJourney!));
  const malformed: Readonly<Record<string, Candidate>> = {
    "the target occurrence omitted": noTarget,
    "the target occurrence omitted and support denied": { ...noTarget, supported: false },
    "the source named as the target occurrence": { ...help, targetJourney: help.source },
    "another vertex and entry": { ...help, target: "urn:s:second", toEntry: "urn:e:body-second" }
  };
  for (const [name, candidate] of Object.entries(malformed)) {
    assert.deepEqual(kernel.footprint(start, candidate), kernel.footprint(start, help), name);
    assert.deepEqual(kernel.apply(start, candidate), kernel.apply(start, help), name);
  }
  // An unsupported candidate keeps its footprint and stays unsupported, whatever the caller claims.
  const adjacent = offered("urn:t:adjacent");
  assert.deepEqual(kernel.footprint(start, { ...adjacent, supported: true }), kernel.footprint(start, adjacent));
  assert.throws(() => kernel.apply(start, { ...adjacent, supported: true }), /is not supported/);

  // What the configuration does not offer is refused by both: a stay that was left, and a suspended one.
  const left = kernel.apply(start, offered("urn:t:close"));
  const invoking = createKernel(invocation.model);
  const page = invoking.open(site);
  const share = invoking.candidates(page).find((item) => item.edge === "urn:inv:share")!;
  const shared = invoking.apply(page, share);
  for (const ask of [() => kernel.footprint(left, help), () => kernel.apply(left, help), () => invoking.footprint(shared, share), () => invoking.apply(shared, share)]) {
    assert.throws(ask, /^Error: Candidate urn:(ct:help|inv:share) is not offered by the current configuration$/);
  }
});

test("a movement is grounded only while its source holds that stay, and only by its own edge", () => {
  const kernel = createKernel(moves.model);
  const start = kernel.open(site);
  const offered = (configuration: Configuration, edge: string) => kernel.candidates(configuration).find((item) => item.edge === edge)!;
  const refusal = (before: Configuration, candidate: Candidate) =>
    unauthorized({ model: moves.model, before, candidate }, stated(moves.model, before, candidate)!) ?? "";
  const left = kernel.apply(start, offered(start, "urn:t:close"));
  assert.match(refusal(left, offered(start, "urn:t:open-menu")), /the Graph does not ground enter/);
  // An exit continuation is grounded only once its child has reached that exit.
  const wizard = kernel.open({ ...site, select: { "urn:j:body": "urn:e:body-wizard" } });
  const stepped = kernel.apply(wizard, offered(wizard, "urn:t:step-done"));
  assert.match(refusal(wizard, offered(stepped, "urn:t:wizard-done")), /the Graph does not ground exit/);
  // An invocation's own exit, claimed as the target of an edge that does not lead there, grounds no completion.
  const { configuration, candidate } = reach({ ...dialogEscape, state: () => undefined });
  const claimed = { ...candidate, target: "urn:x:dialog-closed" };
  assert.match(
    unauthorized({ model: invocation.model, before: configuration, candidate: claimed }, { kind: "exit", occurrence: candidate.source, exit: claimed.target }) ?? "",
    /the Graph does not ground exit/
  );
});

/** Every fixture's model, and every way to open it. */
async function everyOpening() {
  const names = ["semantics/", "executable/"].map(async (folder) => (await readdir(new URL(folder, fixtures))).map((name) => `${folder}${name}`));
  return Promise.all((await Promise.all(names)).flat().filter((name) => name.endsWith(".yamlld")).map(async (name) => {
    const model = await modelOf(new URL(name, fixtures));
    const unowned = [...model.vertices].filter(([, vertex]) => vertex.kind === "composite" && vertex.journey === undefined).map(([id]) => id);
    return { name, model, entries: [...model.entries.keys(), ...unowned] };
  }));
}

/** Every configuration within a few performed moves of any opening of any fixture. */
async function explored() {
  return (await everyOpening()).flatMap(({ name, model, entries }) => {
    const kernel = createKernel(model);
    const levels = [entries.map((entry) => kernel.open({ entry }))];
    for (let depth = 1; depth < 4; depth++) {
      levels.push(levels.at(-1)!.flatMap((before) => kernel.permittedMoves(before).filter((item) => item.supported).map((item) => kernel.apply(before, item))));
    }
    return levels.flat().map((before) => ({ name, model, kernel, before }));
  });
}
const configurations = await explored();

/** The movement the production rule states for a candidate, if it states one. */
function stated(model: UjgModel, before: Configuration, candidate: Candidate): Movement | undefined {
  const rule = defaultRules.find((item) => item.rule === candidate.rule)!;
  return rule.executable ? rule.movement(model, before, candidate) : undefined;
}

type Field = Movement extends infer M ? M extends Movement ? Exclude<keyof M, "kind"> : never : never;

/** Every value of the same sort as each field of a movement. */
const values = (model: UjgModel, before: Configuration): Record<Field, readonly unknown[]> => ({
  occurrence: [...before.journeys.keys()],
  vertex: [...model.vertices.keys()],
  exit: [...model.vertices.keys()],
  entry: [...model.entries.keys()],
  edge: [...model.transitions.keys(), ...model.entryTransitions.keys()],
  selection: [new Map(), ...[...model.entries.keys()].map((entry) => selectionOf(model, entry))]
});

/** Every movement that differs from `movement` in exactly one field. */
const variants = (movement: Movement, domain: Record<Field, readonly unknown[]>) => Object.entries(movement)
  .filter(([field]) => field !== "kind")
  .flatMap(([field, own]) => domain[field as Field].filter((value) => !isDeepStrictEqual(value, own)).map((value) => ({ ...movement, [field]: value }) as Movement));

test("the Graph grounds each rule's movement and none that differs from it in one field", () => {
  for (const { name, model, kernel, before } of configurations) {
    const domain = values(model, before);
    for (const candidate of kernel.candidates(before)) {
      const movement = stated(model, before, candidate);
      if (!movement) continue;
      const situation = { model, before, candidate };
      const where = `${name}: ${candidate.edge} at ${candidate.source}`;
      assert.equal(unauthorized(situation, movement), undefined, where);
      for (const variant of variants(movement, domain)) assert.ok(unauthorized(situation, variant), `${where}: ${variant.kind} ${JSON.stringify(variant)}`);
    }
  }
});

/** Journey occurrences of `before` that `after` no longer holds exactly as they were. */
const touched = (before: Configuration, after: Configuration) =>
  [...before.journeys].filter(([id, occurrence]) => !isDeepStrictEqual(after.journeys.get(id), occurrence)).map(([id]) => id);

test("application changes only what the calculation writes, and only a departure cancels, leaving the invocation and its source", () => {
  const performed = new Set<Movement["kind"]>();
  let cancellations = 0;
  for (const { name, model, kernel, before } of configurations) {
    for (const candidate of kernel.permittedMoves(before).filter((item) => item.supported)) {
      const { movement, writes, cancelled } = calculate({ model, before, candidate }, stated(model, before, candidate));
      const after = kernel.apply(before, candidate);
      const where = `${name}: ${candidate.edge} at ${candidate.source}`;
      assert.deepEqual(touched(before, after).filter((id) => !writes.has(id)), [], where);
      for (const invoked of cancelled) {
        cancellations++;
        assert.deepEqual([movement!.kind, after.journeys.has(invoked.id), after.journeys.has(invokingSource(before, invoked)!.id)], ["depart", false, false], where);
      }
      performed.add(movement!.kind);
    }
  }
  // Not vacuous: the fixtures cancel an invocation and perform every primitive.
  assert.ok(cancellations > 0);
  const primitives = { enter: true, exit: true, select: true, suspend: true, depart: true } satisfies Record<Movement["kind"], true>;
  assert.deepEqual([...performed].sort(), Object.keys(primitives).sort());
});
