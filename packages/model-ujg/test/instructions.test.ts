// From a Graph movement to an operation: the planner states what was taken, from where to where, and lowering turns
// that into an operation without reading the structure again, whichever Graph construct declares the transition.
import assert from "node:assert/strict";
import test from "node:test";

import type { Configuration } from "../src/graph/configuration.js";
import type { Instruction } from "../src/instruction.js";
import { instructionFor } from "../src/planner/instructions.js";
import { completeMovement, lowerStep } from "../src/lowering/lower.js";
import { createKernel, type Candidate } from "../src/planner/kernel.js";
import { graphOf } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { materializationsOf, movementOf } from "./support/observable.js";
import { byId } from "./support/records.js";

const command = "press", presence = "urn:observation-event:presence";
/** A page with a form and an aside beside a page without any, and one movement of each class. */
const graph = graphOf({
  site: {
    entries: { site: "page", plain: "text" }, composites: { page: ["form", "aside"] }, states: { text: {} },
    transitions: { border: { kind: "adjacent", from: "page", to: "text" }, again: { from: "page", fromExit: "sent", to: "page", toEntry: "form-second" } }
  },
  form: {
    entries: { form: "draft", "form-second": "review" }, defaultEntry: "form", exits: ["sent"],
    states: { review: {}, draft: {
      pick: { kind: "composition", toEntry: "aside-second", command }, ask: { kind: "invoking", toEntry: "dialog", command }, go: { kind: "outgoing", toEntry: "other", command }
    } },
    transitions: { edit: { from: "draft", to: "review", command }, send: { from: "draft", to: "sent", command } }
  },
  aside: { entries: { aside: "hint", "aside-second": "help" }, defaultEntry: "aside", states: { hint: {}, help: {} } },
  dialog: { entries: { dialog: "question" }, states: { question: {} } },
  other: { entries: { other: "landing" }, states: { landing: {} } }
});
const modality = "keyboard", steps: string[] = [];
const model = modelWith({
  graph,
  surface: { surfaces: byId({ id: "button", graphNode: command }, ...["text", "landing"].map((state) => ({ id: `${state} shown`, graphNode: state }))) },
  observability: {
    inputModalities: byId({ id: modality }),
    observationEvents: byId(...["activate", presence].map((id) => ({ id, requiredInputModalityProfiles: [] }))),
    observationBindings: byId(
      { id: "pressed", surface: "button", event: "activate", expectedMatchCount: 1, locators: [] },
      ...["text shown", "landing shown"].map((surface) => ({ id: `${surface} once`, surface, event: presence, expectedMatchCount: 1, locators: [] }))
    )
  },
  operability: { materializations: byId(
    { id: "leave-from-hint", transition: "border", modality, steps, direction: "operability:forward", sourceState: "hint" },
    { id: "leave-from-help", transition: "border", modality, steps, direction: "operability:forward", sourceState: "help" },
    { id: "return", transition: "border", modality, steps, direction: "operability:backward" }
  ) }
});
const kernel = createKernel(model);
const page = kernel.open({ entry: "site" }), text = kernel.open({ entry: "plain" });
const candidateOf = (configuration: Configuration, edge: string): Candidate => kernel.candidates(configuration).find((item) => item.edge === edge)!;
const planned = (configuration: Configuration, candidate: Candidate) => instructionFor(graph, kernel.take(configuration, candidate));
const instructionOf = (configuration: Configuration, edge: string) => planned(configuration, candidateOf(configuration, edge)).instruction;
const sent = kernel.apply(page, candidateOf(page, "send"));
/** The instruction of one movement of each class, by what was performed where. */
const projected: Readonly<Record<string, Instruction>> = {
  ...Object.fromEntries(["edit", "send", "pick", "ask", "go", "border"].map((edge) => [edge, instructionOf(page, edge)])),
  "border, back": instructionOf(text, "border"), again: instructionOf(sent, "again")
};
const completed = (instruction: Instruction) => completeMovement(model, movementOf(lower(instruction)));
const lower = (instruction: Instruction) => lowerStep(model, instruction, { sequence: 0, actorId: "someone", touchpointId: "web", entry: "site", references: {} });

test("an instruction carries the ends the Graph resolved and where input can start, the same for every construct", () => {
  const sourceStates = ["draft"];
  const endpoints = Object.entries(projected).map(([name, instruction]) => {
    assert.ok(instruction.kind !== "state");
    const { from, to, selectedEntry: _entry, arrivals: _arrivals, ...movement } = instruction;
    return [name, { ...movement, from: from.vertex, to: to.vertex }];
  });
  assert.deepEqual(Object.fromEntries(endpoints), {
    edit: { kind: "transition", transition: "edit", from: "draft", to: "review", sourceStates },
    send: { kind: "transition", transition: "send", from: "draft", to: "sent", sourceStates },
    pick: { kind: "transition", transition: "pick", from: "draft", to: "help", sourceStates },
    ask: { kind: "transition", transition: "ask", from: "draft", to: "question", sourceStates },
    go: { kind: "transition", transition: "go", from: "draft", to: "landing", sourceStates },
    border: { kind: "transition", transition: "border", from: "page", to: "text", direction: "forward", sourceStates: ["draft", "hint"] },
    "border, back": { kind: "transition", transition: "border", from: "text", to: "page", direction: "backward", sourceStates: ["text"] },
    again: { kind: "control-flow", transition: "again", from: "page", to: "page", fromExit: "sent", toEntry: "form-second" }
  });
});

test("a movement runs in the context that offers it, and a continuation in that of the child that exited", () => {
  const contexts = [[page, "edit"], [page, "border"], [sent, "again"]] as const;
  assert.deepEqual(contexts.map(([configuration, edge]) => planned(configuration, candidateOf(configuration, edge)).entry), ["form", "site", "form"]);
});

test("only the identity of a movement is taken from the caller, and one that is not offered has no instruction", () => {
  const misstated = { ...candidateOf(page, "pick"), target: "landing", command: "another" };
  assert.deepEqual(planned(page, misstated), planned(page, candidateOf(page, "pick")));
  assert.throws(() => planned(sent, candidateOf(page, "edit")), /edit is not offered by the current configuration/);
});

test("an operation leads where its instruction says, whichever construct declares the transition and whatever it declares", () => {
  const ends = { from: { id: "review", label: undefined, type: "State" }, to: { id: "landing", label: undefined, type: "State" } };
  for (const [name, instruction] of Object.entries(projected)) {
    assert.ok(instruction.kind !== "state");
    const elsewhere = { ...instruction, from: { ...instruction.from, vertex: "review" }, to: { ...instruction.to, vertex: "landing" } };
    const step = lower(elsewhere);
    assert.ok(step.kind !== "state", name);
    assert.deepEqual([step.transition.from, step.transition.to], ["review", "landing"], name);
    if (step.kind === "required-movement") assert.deepEqual({ from: step.from, to: step.to }, ends, name);
  }
  const continued = lower({ ...projected.again!, fromExit: "draft", toEntry: "other" } as Instruction);
  assert.ok(continued.kind === "control-flow");
  assert.deepEqual([continued.transition.fromExitRef, continued.fromExit?.id, continued.transition.toEntryRef, continued.toEntry?.stateId], ["draft", "draft", "other", "landing"]);
});

test("a movement is performed by its Command and the materializations that apply to it, whichever construct it is", () => {
  const performed = (name: string) => {
    const operation = completed(projected[name]!);
    return [operation.observation?.surface.id, materializationsOf(operation)];
  };
  for (const name of ["edit", "send", "pick", "ask", "go"]) {
    const lowered = lower(projected[name]!);
    assert.ok(lowered.kind === "required-movement", name);
    assert.equal(lowered.observation?.surface.id, "button", name);
    assert.throws(() => completed(projected[name]!), /cannot complete without materialisations/, name);
  }
  assert.deepEqual([performed("border"), performed("border, back")], [[undefined, ["leave-from-hint"]], [undefined, ["return"]]]);
  // The same crossing, once another child state is current.
  const helped = kernel.apply(page, candidateOf(page, "pick"));
  assert.deepEqual(materializationsOf(completed(instructionOf(helped, "border"))), ["leave-from-help"]);
});

test("an operation carries the one EntryBinding of its entry, and several name no opening", () => {
  const opened = (...entryBindings: readonly Readonly<{ id: string; entry: string; value: string }>[]) =>
    lowerStep({ ...model, entryBinding: { entryBindings: byId(...entryBindings) } }, projected.edit!, { sequence: 0, actorId: "someone", touchpointId: "web", entry: "site", references: {} }).entryBinding;
  const home = { id: "home", entry: "site", value: "/" }, other = { id: "other", entry: "other", value: "/other" };
  assert.deepEqual([opened(home, other), opened(other)], [{ id: "home", label: undefined, value: "/" }, undefined]);
  assert.throws(() => opened(home, { ...home, id: "again" }), /Expected at most one EntryBinding for site, found 2/);
});
