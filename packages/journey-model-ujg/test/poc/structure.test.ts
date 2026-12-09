// The rule language and the shape of the declarative rules: stratified evaluation that refuses what it cannot
// evaluate, and shared rules that never read how a movement is classified.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluate, load, parseRule } from "./declarative/engine.js";
import { signatureOf } from "./declarative/front.js";
import { constructRules, sharedRules, stage9Rules } from "./declarative/rules.js";
import { deltaVocabulary, intentVocabulary } from "./delta.js";
import { constructRelations } from "./relations.js";

describe("rule engine", () => {
  const declared = { edge: ["from", "to"] };
  it("reaches the least fixpoint of a recursive rule", () => {
    const program = load({ base: "path(X, Y) :- edge(X, Y)", step: "path(X, Z) :- edge(X, Y), path(Y, Z)" }, declared);
    const result = evaluate(program, new Map([["edge", [["a", "b"], ["b", "c"]]]]));
    assert.deepEqual([...result.facts.get("path")!].map((tuple) => tuple.join("")).sort(), ["ab", "ac", "bc"]);
    assert.deepEqual(program.components, [["path"]]);
  });
  it("refuses negation inside a recursive component", () => {
    assert.throws(() => load({ p: "p(X) :- edge(X, _), not q(X)", q: "q(X) :- p(X)", r: "p(X) :- q(X)" }, declared), /Unstratified negation/);
  });
  it("refuses unknown relations, inconsistent arities and unsafe variables", () => {
    assert.throws(() => load({ p: "p(X) :- unknown(X)" }, declared), /unknown relation/);
    assert.throws(() => load({ p: "p(X) :- edge(X)" }, declared), /arity/);
    assert.throws(() => load({ p: "p(X, Y) :- edge(X, _)" }, declared), /unsafe/);
    assert.throws(() => load({ p: "p(X) :- not edge(X, X)" }, declared), /unsafe/);
  });
  it("stratifies the Stage 9 rules", () => {
    const program = load(stage9Rules, signatureOf(stage9Rules));
    assert.ok(program.strata.length > 1);
    assert.ok(program.components.some((component) => component.includes("leave") && component.includes("cancel")));
  });
});

describe("rule shape", () => {
  const relationsOf = (text: string) => parseRule("rule", text).body.map((literal) => literal.relation);
  it("no shared rule reads a construct classification or a construct's own derivation", () => {
    const constructOwn = Object.entries(constructRules).map(([name, text]) => parseRule(name, text).head.relation)
      .filter((relation) => !(relation in deltaVocabulary) && !(relation in intentVocabulary));
    const forbidden = new Set<string>([...constructRelations, ...constructOwn]);
    const readers = Object.entries(sharedRules).filter(([, text]) => relationsOf(text).some((relation) => forbidden.has(relation)));
    assert.deepEqual(readers, []);
  });
});
