// The simplest finite fixed-point evaluator for rules as data: naive iteration to a fixpoint per stratum, strata from
// predicate dependency. Loading rejects unknown relations, inconsistent arities, unsafe variables and negation inside a
// recursive component. Safe rules without function symbols range over the constants of the input facts and the rule
// text, so evaluation is finite. Semi-naive evaluation is out of scope.
import type { Tuple } from "../delta.js";

export type Atom = Readonly<{ relation: string; terms: readonly string[] }>;
export type Literal = Atom & Readonly<{ negated: boolean }>;
export type Rule = Readonly<{ name: string; head: Atom; body: readonly Literal[] }>;
export type Program = Readonly<{ rules: readonly Rule[]; strata: readonly (readonly Rule[])[]; stratumOf: ReadonlyMap<string, number>; components: readonly (readonly string[])[] }>;
export type Result = Readonly<{ facts: ReadonlyMap<string, readonly Tuple[]>; iterations: number; derived: number }>;

/** Builtin comparison over bound terms; the only non-relational literal. */
const builtins: Readonly<Record<string, (left: string, right: string) => boolean>> = { neq: (left, right) => left !== right };

const isVariable = (term: string) => /^[A-Z_]/.test(term);
const unquote = (term: string) => (term.startsWith("\"") ? term.slice(1, -1) : term);

function parseAtom(text: string): Literal {
  const match = /^(not\s+)?([A-Za-z]\w*)\((.*)\)$/.exec(text.trim());
  if (!match) throw new Error(`Malformed literal: ${text}`);
  return { negated: !!match[1], relation: match[2], terms: match[3].split(",").map((term) => unquote(term.trim())) };
}

/** `head(T, …) :- literal, not literal, …` with variables capitalized, `_` anonymous and constants bare or quoted. */
export function parseRule(name: string, text: string): Rule {
  const [head, body = ""] = text.split(":-");
  const literals = body.match(/(not\s+)?[A-Za-z]\w*\([^()]*\)/g) ?? [];
  return { name, head: parseAtom(head), body: literals.map(parseAtom) };
}

const variables = (literals: readonly Atom[]) => new Set(literals.flatMap((literal) => literal.terms.filter((term) => isVariable(term) && term !== "_")));

function assertSafe(rule: Rule): void {
  const bound = variables(rule.body.filter((literal) => !literal.negated && !(literal.relation in builtins)));
  const needed = [...variables([rule.head]), ...variables(rule.body.filter((literal) => literal.negated || literal.relation in builtins))];
  const unsafe = needed.filter((term) => !bound.has(term));
  if (unsafe.length) throw new Error(`Rule ${rule.name} is unsafe: ${unsafe.join(", ")} not bound by a positive literal`);
}

function assertSignature(rules: readonly Rule[], declared: Readonly<Record<string, readonly string[]>>): void {
  const arity = new Map(Object.entries(declared).map(([relation, columns]) => [relation, columns.length]));
  const heads = new Set(rules.map((rule) => rule.head.relation));
  for (const rule of rules) for (const atom of [rule.head, ...rule.body]) {
    if (atom.relation in builtins) continue;
    if (!arity.has(atom.relation) && !heads.has(atom.relation)) throw new Error(`Rule ${rule.name} uses unknown relation ${atom.relation}`);
    if ((arity.get(atom.relation) ?? atom.terms.length) !== atom.terms.length) throw new Error(`Rule ${rule.name} uses ${atom.relation} with arity ${atom.terms.length}`);
    arity.set(atom.relation, atom.terms.length);
  }
}

type Edge = Readonly<{ from: string; to: string; negated: boolean }>;

/** Strongly connected components of the derived predicates, dependencies first (Tarjan). */
function components(nodes: readonly string[], edges: readonly Edge[]): string[][] {
  const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], result: string[][] = [];
  const visit = (node: string) => {
    index.set(node, index.size); low.set(node, index.get(node)!); stack.push(node);
    for (const { to } of edges.filter((edge) => edge.from === node)) {
      if (!index.has(to)) { visit(to); low.set(node, Math.min(low.get(node)!, low.get(to)!)); }
      else if (stack.includes(to)) low.set(node, Math.min(low.get(node)!, index.get(to)!));
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    for (let member = stack.pop()!; ; member = stack.pop()!) { component.push(member); if (member === node) break; }
    result.push(component);
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return result;
}

/** Parses, checks and stratifies a rule set; throws on unstratified negation. */
export function load(source: Readonly<Record<string, string>>, declared: Readonly<Record<string, readonly string[]>>): Program {
  const rules = Object.entries(source).map(([name, text]) => parseRule(name, text));
  assertSignature(rules, declared);
  rules.forEach(assertSafe);
  const derived = [...new Set(rules.map((rule) => rule.head.relation))];
  const edges = rules.flatMap((rule) => rule.body.filter((literal) => derived.includes(literal.relation)).map((literal) => ({ from: rule.head.relation, to: literal.relation, negated: literal.negated })));
  const sccs = components(derived, edges);
  const componentOf = new Map(sccs.flatMap((component, position) => component.map((node) => [node, position] as const)));
  const stratumOf = new Map<string, number>();
  for (const component of sccs) {
    const outgoing = edges.filter((edge) => component.includes(edge.from));
    const inner = outgoing.find((edge) => edge.negated && componentOf.get(edge.to) === componentOf.get(edge.from));
    if (inner) throw new Error(`Unstratified negation: ${inner.from} depends negatively on ${inner.to} in a recursive component`);
    const level = Math.max(0, ...outgoing.filter((edge) => !component.includes(edge.to)).map((edge) => stratumOf.get(edge.to)! + (edge.negated ? 1 : 0)));
    for (const node of component) stratumOf.set(node, level);
  }
  const strata = [...new Set(stratumOf.values())].sort((left, right) => left - right).map((level) => rules.filter((rule) => stratumOf.get(rule.head.relation) === level));
  const recursive = sccs.filter((component) => component.length > 1 || edges.some((edge) => edge.from === component[0] && edge.to === component[0]));
  return { rules, strata, stratumOf, components: recursive };
}

type Relation = { tuples: Tuple[]; keys: Set<string>; byFirst: Map<string, Tuple[]> };
type Binding = ReadonlyMap<string, string>;

class Store {
  readonly relations = new Map<string, Relation>();
  relation(name: string): Relation {
    if (!this.relations.has(name)) this.relations.set(name, { tuples: [], keys: new Set(), byFirst: new Map() });
    return this.relations.get(name)!;
  }
  add(name: string, tuple: Tuple): boolean {
    const relation = this.relation(name);
    const key = tuple.join("\u0000");
    if (relation.keys.has(key)) return false;
    relation.keys.add(key);
    relation.tuples.push(tuple);
    if (!relation.byFirst.has(tuple[0])) relation.byFirst.set(tuple[0], []);
    relation.byFirst.get(tuple[0])!.push(tuple);
    return true;
  }
}

const resolve = (term: string, binding: Binding) => (isVariable(term) ? binding.get(term) : term);

function unify(terms: readonly string[], tuple: Tuple, binding: Binding): Binding | undefined {
  const next = new Map(binding);
  for (const [position, term] of terms.entries()) {
    if (term === "_") continue;
    const value = resolve(term, next);
    if (value === undefined) next.set(term, tuple[position]);
    else if (value !== tuple[position]) return undefined;
  }
  return next;
}

function* matches(store: Store, literal: Literal, binding: Binding): Generator<Binding> {
  const relation = store.relation(literal.relation);
  const first = resolve(literal.terms[0], binding);
  const candidates = first === undefined || literal.terms[0] === "_" ? relation.tuples : relation.byFirst.get(first) ?? [];
  for (const tuple of candidates) {
    const next = unify(literal.terms, tuple, binding);
    if (next) yield next;
  }
}

/** Positive literals in written order, then builtins and negations over their bindings. */
function* solve(store: Store, body: readonly Literal[], binding: Binding = new Map()): Generator<Binding> {
  const [literal, ...rest] = body;
  if (!literal) { yield binding; return; }
  if (literal.relation in builtins) {
    if (builtins[literal.relation](resolve(literal.terms[0], binding)!, resolve(literal.terms[1], binding)!)) yield* solve(store, rest, binding);
    return;
  }
  if (literal.negated) {
    if (matches(store, literal, binding).next().done) yield* solve(store, rest, binding);
    return;
  }
  for (const next of matches(store, literal, binding)) yield* solve(store, rest, next);
}

const ordered = (body: readonly Literal[]) => [
  ...body.filter((literal) => !literal.negated && !(literal.relation in builtins)),
  ...body.filter((literal) => literal.negated || literal.relation in builtins)
];

/** Naive evaluation: each stratum re-derives every rule from all facts until nothing new appears. */
export function evaluate(program: Program, input: ReadonlyMap<string, readonly Tuple[]>): Result {
  const store = new Store();
  for (const [name, tuples] of input) { store.relation(name); for (const tuple of tuples) store.add(name, tuple); }
  let iterations = 0;
  for (const stratum of program.strata) {
    for (let changed = true; changed; ) {
      iterations++;
      const pending = stratum.flatMap((rule) => [...solve(store, ordered(rule.body))].map((binding) => [rule.head.relation, rule.head.terms.map((term) => resolve(term, binding)!)] as const));
      changed = pending.map(([name, tuple]) => store.add(name, tuple)).filter(Boolean).length > 0;
    }
  }
  const count = (tuples: Iterable<readonly Tuple[]>) => [...tuples].reduce((sum, list) => sum + list.length, 0);
  const facts = new Map([...store.relations].map(([name, relation]) => [name, relation.tuples as readonly Tuple[]]));
  return { facts, iterations, derived: count(facts.values()) - count(input.values()) };
}
