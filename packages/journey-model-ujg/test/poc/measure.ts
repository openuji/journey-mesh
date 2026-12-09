// Prints the measurements REPORT.md quotes: code lines, invocation-reasoning places and construct-class tests over
// both whole forms and the current code they would replace, and the declarative rule dependency graph.
// Run from packages/journey-model-ujg: node --import tsx test/poc/measure.ts
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";

import { load, parseRule, type Program } from "./declarative/engine.js";
import { signatureOf } from "./declarative/front.js";
import * as ruleGroups from "./declarative/rules.js";
import { typedScope, type implementations } from "./implementations.js";
import { stage9 as primitivesStage9, stage9a as primitivesStage9a } from "./primitives/kernel.js";
import { constructRelations } from "./relations.js";
import { closure, constructs, verdicts } from "./typed/front.js";

const source = (path: string) => new URL(`../../${path}`, import.meta.url);

/** A measured unit: a whole file, or the named top-level declarations of one; `only` and `without` select code units. */
type Unit = Readonly<{ path: string; names?: readonly string[]; only?: readonly string[]; without?: readonly string[] }>;

const sourceFile = (path: string) => ts.createSourceFile(path, readFileSync(source(path), "utf8"), ts.ScriptTarget.Latest, true);

/** Top-level statements, narrowed to the named declarations when given. */
function statements(unit: Unit): readonly ts.Node[] {
  const file = sourceFile(unit.path);
  const nameOf = (node: ts.Statement) => (ts.isFunctionDeclaration(node) ? node.name?.text
    : ts.isVariableStatement(node) ? node.declarationList.declarations.map((item) => item.name.getText(file)).join(",") : undefined);
  return file.statements.filter((node) => !unit.names || unit.names.some((name) => nameOf(node)?.split(",").includes(name)));
}

/** Lines holding at least one token: blank lines and comments excluded. */
const codeLines = (unit: Unit): number => nodeLines(statements(unit));

function nodeLines(nodes: readonly ts.Node[]): number {
  const lines = new Set<number>();
  for (const node of nodes) {
    const file = node.getSourceFile();
    const visit = (item: ts.Node) => {
      if (item.getChildCount(file) === 0) {
        const start = file.getLineAndCharacterOfPosition(item.getStart(file)).line;
        const end = file.getLineAndCharacterOfPosition(item.getEnd()).line;
        for (let line = start; line <= end; line++) lines.add(line);
      }
      item.getChildren(file).forEach(visit);
    };
    visit(node);
  }
  return lines.size;
}

const unwrap = (node: ts.Expression): ts.Expression =>
  (ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);

/** Whether a code unit is one of the given ones: by its name, its member name, or the object it is a member of. */
const among = (names: readonly string[], name: string) => names.some((item) => name === item || name.endsWith(`.${item}`) || name.startsWith(`${item}.`));

/** Named code units: top-level functions and declarations, with an object literal's members as units of their own. */
function units(unit: Unit): readonly (readonly [string, ts.Node])[] {
  return statements(unit).flatMap((node): (readonly [string, ts.Node])[] => {
    const file = node.getSourceFile();
    if (!ts.isVariableStatement(node)) return [[(node as ts.NamedDeclaration).name?.getText(file) ?? "?", node]];
    return node.declarationList.declarations.flatMap((item): (readonly [string, ts.Node])[] => {
      const value = item.initializer && unwrap(item.initializer);
      const members = value && ts.isObjectLiteralExpression(value) ? value.properties.filter((member) => !ts.isSpreadAssignment(member)) : [];
      return members.length ? members.map((member) => [`${item.name.getText(file)}.${member.name!.getText(file).replaceAll("\"", "")}`, member] as const) : [[item.name.getText(file), item]];
    });
  }).filter(([name]) => (!unit.only || among(unit.only, name)) && !among(unit.without ?? [], name));
}

const isFunction = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
  || ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && !!node.initializer && (ts.isArrowFunction(unwrap(node.initializer)) || ts.isFunctionExpression(unwrap(node.initializer))))
  || ts.isShorthandPropertyAssignment(node);

/** An identifier that names a value, not a property key or a member read through another object. */
const isReference = (item: ts.Node): item is ts.Identifier => ts.isIdentifier(item)
  && !((ts.isPropertyAssignment(item.parent) || ts.isPropertyAccessExpression(item.parent) || ts.isPropertySignature(item.parent)) && item.parent.name === item);

/** Functions and the calls between them: an identifier in one function naming another function of the measured files. */
function dependencyGraph(list: readonly Unit[]): Readonly<{ nodes: number; edges: number }> {
  const all = list.flatMap(units).filter(([, node]) => isFunction(node));
  const simple = (name: string) => name.split(".").pop()!.replaceAll("\"", "");
  const names = new Set(all.map(([name]) => simple(name)));
  let edges = 0;
  for (const [name, node] of all) {
    const referenced = new Set<string>();
    const visit = (item: ts.Node) => {
      if (isReference(item) && names.has(item.text) && item.text !== simple(name)) referenced.add(item.text);
      item.getChildren().forEach(visit);
    };
    visit(node);
    edges += referenced.size;
  }
  return { nodes: all.length, edges };
}

/** The rule-level dependency graph: a rule depends on every rule deriving a relation its body reads. */
function ruleGraph(record: Readonly<Record<string, string>>): Readonly<{ nodes: number; edges: number }> {
  const rules = Object.entries(record).map(([name, text]) => parseRule(name, text));
  const edges = rules.reduce((total, rule) => total + rules.filter((other) => rule.body.some((literal) => literal.relation === other.head.relation)).length, 0);
  return { nodes: rules.length, edges };
}

/** Code units that read the invocation origin, directly or through a helper that does nothing else. */
const invocationReaders = (unit: Unit) =>
  units(unit).filter(([, node]) => /invokedFrom|invokedOrigin\(|invocations\(/.test(node.getText())).map(([name]) => `${unit.path.split("/").pop()}#${name}`);

/** Comparisons of a discriminator with a Graph transition class or a kernel candidate rule name, per code unit. */
function classTests(unit: Unit): ReadonlyMap<string, number> {
  const classes = /^"(transition|adjacent|composition|outgoing|invoking|exit-continuation|entry-transition|invocation|state-collection)"$|^\w+Rule\.rule$/;
  const counts = new Map<string, number>();
  for (const [name, node] of units(unit)) {
    const file = node.getSourceFile();
    const visit = (item: ts.Node) => {
      const equality = ts.isBinaryExpression(item) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(item.operatorToken.kind);
      if (equality && [item.left, item.right].some((side) => classes.test(side.getText(file)))) counts.set(name, (counts.get(name) ?? 0) + 1);
      item.getChildren(file).forEach(visit);
    };
    visit(node);
  }
  return counts;
}
const poc = (path: string): Unit => ({ path: `test/poc/${path}` });
const shared = [poc("delta.ts")];
const forms: Readonly<Record<string, readonly Unit[]>> = {
  declarative: [poc("relations.ts"), poc("declarative/engine.ts"), poc("declarative/rules.ts"), poc("declarative/front.ts"), ...shared],
  typed: [poc("typed/front.ts"), ...shared],
  current: [
    ...["adjacency", "composition", "discovery", "exit-continuation", "invocation", "outgoing", "transition"].map((name) => ({ path: `src/semantics/rules/${name}.ts` })),
    { path: "src/semantics/kernel.ts", names: ["collectConstraints", "suspendedMap", "protectSuspended", "requiredDescription", "pendingRequired", "denialsOf", "evaluate", "sameRetainedSource", "sameInvocation", "invocationBreach", "assertInvocationsPreserved"] },
    { path: "src/semantics/footprint.ts" },
    { path: "src/semantics/walk.ts", names: ["declaredExit", "returnedInvocation"] }
  ]
};

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

console.log("## Code lines (blank and comment lines excluded)");
for (const [name, list] of Object.entries(forms)) console.log(`${name}: ${sum(list.map(codeLines))} = ${list.map((unit) => `${unit.path.split("/").slice(-2).join("/")}${unit.names ? "*" : ""} ${codeLines(unit)}`).join(", ")}`);
const discovery = forms.current.flatMap((unit) => units(unit).filter(([name]) => name.endsWith(".candidates") || unit.path.endsWith("discovery.ts")).map(([, node]) => node));
console.log(`current candidate discovery, which neither form re-implements: ${nodeLines(discovery)}`);

console.log("\n## Dependency structure (named units, references between them)");
console.log(`declarative rules: ${JSON.stringify(ruleGraph(ruleGroups.stage9Rules))}, declarative code: ${JSON.stringify(dependencyGraph(forms.declarative.filter((unit) => !unit.path.endsWith("rules.ts"))))}`);
for (const name of ["typed", "current"]) console.log(`${name}: ${JSON.stringify(dependencyGraph(forms[name]))}`);

console.log("\n## Places that read the invocation origin");
const allRules = ruleGroups.stage9Rules;
const invocationRules = (record: Readonly<Record<string, string>>) =>
  Object.keys(record).filter((name) => parseRule(name, record[name]).body.some((literal) => ["invokedFrom", "invoked"].includes(literal.relation)));
for (const [group, record] of Object.entries({ shared: ruleGroups.sharedRules, construct: ruleGroups.constructRules, scope: ruleGroups.scopeRules, restriction: ruleGroups.restrictionRules })) {
  console.log(`declarative ${group} rules: ${invocationRules(record).length} (${invocationRules(record).join(", ")})`);
}
for (const [name, list] of Object.entries(forms)) {
  const readers = list.filter((unit) => !unit.path.endsWith("rules.ts")).flatMap(invocationReaders);
  console.log(`${name} code units: ${readers.length} (${readers.join(", ")})`);
}

console.log("\n## Construct-class tests per code unit");
for (const [name, list] of Object.entries(forms)) {
  const counts = list.flatMap((unit) => [...classTests(unit)].map(([member, count]) => `${unit.path.split("/").pop()}#${member} ${count}`));
  console.log(`${name}: ${counts.join(", ") || "none"}`);
}
const forbidden = new Set<string>([...constructRelations, "sibling"]);
const readers = (record: Readonly<Record<string, string>>) => Object.keys(record).filter((name) => parseRule(name, record[name]).body.some((literal) => forbidden.has(literal.relation)));
console.log(`declarative rules reading construct relations: shared ${readers(ruleGroups.sharedRules).length}, scope ${readers(ruleGroups.scopeRules).length}, construct ${readers(ruleGroups.constructRules).length}, restriction ${readers(ruleGroups.restrictionRules).length}`);
console.log(`typed: ${Object.keys(constructs).length} producers, ${Object.keys(closure).length} closure steps, ${Object.keys(verdicts).length} verdict steps`);

/** The predicate dependency graph of derived relations, one subgraph per stratum, recursive components marked. */
function mermaid(program: Program): string {
  const derived = [...program.stratumOf.keys()];
  const edges = new Set<string>();
  for (const rule of program.rules) for (const literal of rule.body) {
    if (derived.includes(literal.relation)) edges.add(`  ${literal.relation} ${literal.negated ? "-.->|not|" : "-->"} ${rule.head.relation}`);
  }
  const strata = [...new Set(program.stratumOf.values())].sort((left, right) => left - right);
  const recursive = program.components.flat();
  return [
    "flowchart LR",
    ...strata.flatMap((level) => [`  subgraph S${level}[stratum ${level}]`, ...derived.filter((name) => program.stratumOf.get(name) === level).map((name) => `    ${name}`), "  end"]),
    ...[...edges].sort(),
    `  classDef recursive stroke-width:3px`,
    `  class ${recursive.join(",")} recursive`
  ].join("\n");
}

const program = load(allRules, signatureOf(allRules));
console.log(`\n## Rule program\nrules ${program.rules.length}, groups ${Object.entries({ relation: ruleGroups.relationRules, construct: ruleGroups.constructRules, shared: ruleGroups.sharedRules, scope: ruleGroups.scopeRules, restriction: ruleGroups.restrictionRules }).map(([name, group]) => `${name} ${Object.keys(group).length}`).join(", ")}`);
console.log(`derived relations ${program.stratumOf.size}, strata ${program.strata.length}, recursive components ${JSON.stringify(program.components)}`);
console.log(`\n\`\`\`mermaid\n${mermaid(program)}\n\`\`\``);

// ---------------------------------------------------------------------------------------------------------------
// Stage 9a at equal scope (PRIMITIVES.md): the kernel-style baseline with the src lifecycle code it reuses, the typed
// delta without its beyond-scope and Stage 9 steps, and the primitives. Candidate discovery, which all three share,
// plan-lowering instructions, harness adapters and beyond-scope code are measured apart or not at all.

type Name = keyof typeof implementations;
const resolved = (path: string, node: ts.ImportDeclaration) => posix.join(posix.dirname(path), (node.moduleSpecifier as ts.StringLiteral).text).replace(/\.js$/, ".ts");
const importsOf = (path: string) => sourceFile(path).statements.filter(ts.isImportDeclaration);
const stepNames = (steps: readonly (keyof typeof verdicts)[]) => steps.flatMap((step) => [`verdicts.${step}`, verdicts[step].name]);
const typedBeyond = [...typedScope.beyond.closure.map((step) => `closure.${step}`), ...stepNames(typedScope.beyond.verdicts)];
const footprintModule: Unit = { path: "src/semantics/footprint.ts" };
/** The kernel rule members that decide a movement's lifecycle, with the one helper the local rules share for it. */
const ruleLifecycle = ["footprint", "apply", "constraints", "enterTarget"];
const at9a: Readonly<Record<Name, readonly Unit[]>> = {
  kernel9a: [
    poc("kernel9a/kernel.ts"), { ...poc("kernel9a/outgoing.ts"), without: ["candidates", "instruction"] },
    ...importsOf("test/poc/kernel9a/kernel.ts").map((node) => resolved("test/poc/kernel9a/kernel.ts", node)).filter((path) => path.startsWith("src/semantics/rules/")).map((path) => ({ path, only: ruleLifecycle })),
    footprintModule, { path: "src/semantics/walk.ts", names: ["declaredExit", "returnedInvocation", "resolveMove"] }, { path: "src/semantics/scope.ts", names: ["completeExit"] }
  ],
  typedDelta: [{ ...poc("typed/front.ts"), without: [...typedBeyond, ...stepNames(typedScope.stage9)] }, { ...poc("delta.ts"), without: ["checks.discard"] }, { ...footprintModule, names: ["subtree"] }],
  primitives: [
    poc("primitives/movement.ts"), poc("primitives/lifecycle.ts"),
    { ...poc("primitives/kernel.ts"), without: Object.keys(primitivesStage9).filter((key) => !Object.hasOwn(primitivesStage9a, key)).map((key) => `stage9.${key}`) }, footprintModule
  ]
};
const adapters = ["stage9a.ts", "implementations.ts", "differential.ts", "acceptance.ts", "faults.ts"].map(poc);
const tests9a = ["acceptance.test.ts", "primitives.test.ts", "mutation9a.test.ts"].map(poc);
const typedBeyondUnits: readonly Unit[] = [{ ...poc("typed/front.ts"), only: typedBeyond }, { ...poc("delta.ts"), only: ["checks.discard"] }];

const short = (unit: Unit) => unit.path.split("/").pop()!;
const lines = (unit: Unit, select: (name: string) => boolean = () => true) => nodeLines(units(unit).filter(([name]) => select(name)).map(([, node]) => node));
const listed = (list: readonly Unit[]) => list.map((unit) => `${unit.path.split("/").slice(-2).join("/")}${unit.names || unit.only || unit.without ? "*" : ""} ${lines(unit)}`).join(", ");

console.log("\n## Stage 9a at equal scope: code lines (blank and comment lines excluded; * = selected code units)");
for (const [name, list] of Object.entries(at9a)) console.log(`${name}: ${sum(list.map((unit) => lines(unit)))} = ${listed(list)}`);
console.log(`typed delta beyond scope (excluded above): ${sum(typedBeyondUnits.map((unit) => lines(unit)))} = ${listed(typedBeyondUnits)}`);
console.log(`harness adapters: ${sum(adapters.map((unit) => lines(unit)))} = ${listed(adapters)}`);
console.log(`Stage 9a tests: ${sum(tests9a.map((unit) => lines(unit)))} = ${listed(tests9a)}`);

/** Value names a file imports from the package-relative modules a test accepts. */
const importedFrom = (path: string, module: (imported: string) => boolean): readonly string[] => importsOf(path)
  .filter((node) => !node.importClause?.isTypeOnly && module(resolved(path, node)))
  .flatMap((node) => { const bindings = node.importClause?.namedBindings; return bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((item) => !item.isTypeOnly).map((item) => item.name.text) : []; });

/** Code units referencing an existing scope operation, and the references, counted once per unit and operation. */
function scopeReferences(list: readonly Unit[]): Readonly<{ units: number; references: number }> {
  let referencing = 0, references = 0;
  for (const unit of list) {
    const operations = new Set(importedFrom(unit.path, (module) => module === "src/semantics/scope.ts"));
    for (const [, node] of units(unit).filter(([, item]) => isFunction(item))) {
      const named = new Set<string>();
      const visit = (item: ts.Node) => { if (isReference(item) && operations.has(item.text)) named.add(item.text); item.getChildren().forEach(visit); };
      visit(node);
      referencing += named.size ? 1 : 0;
      references += named.size;
    }
  }
  return { units: referencing, references };
}

console.log("\n## Stage 9a at equal scope: dependency structure (function units, references between them; scope.ts operation references)");
for (const [name, list] of Object.entries(at9a)) console.log(`${name}: ${JSON.stringify(dependencyGraph(list))}, scope operations ${JSON.stringify(scopeReferences(list))}`);
/** The primitives' Graph authorization of producer intent, which the baseline's trusted rules have no counterpart for. */
const authorization = ["entryKind", "grounds", "grounded"];
const unauthorized = at9a.primitives.map((unit) => (unit.path.endsWith("primitives/kernel.ts") ? { ...unit, without: [...unit.without ?? [], ...authorization] } : unit));
const authorizationUnits = { ...poc("primitives/kernel.ts"), only: authorization };
console.log(`primitives without Graph authorization: ${sum(unauthorized.map((unit) => lines(unit)))} lines, ${JSON.stringify(dependencyGraph(unauthorized))}; authorization ${lines(authorizationUnits)} lines`);

/**
 * Which code units make each semantic decision, by hand, checked to exist: a unit makes a decision when it computes
 * the outcome from the configuration and the movement, not when it reads another unit's result. Parts are distinct
 * pieces of one decision; `d10` names the unit of the revised D10 check every implementation keeps.
 */
type Decided = Readonly<{ parts: Readonly<Record<string, readonly string[]>>; d10?: readonly string[] }>;
const decisions: Readonly<Record<string, Readonly<Record<Name, Decided>>>> = {
  "departure scope": {
    kernel9a: { parts: { "root of the source": ["outgoing.ts#departure"], "scope of the root": ["outgoing.ts#departure", "outgoing.ts#outgoingRule.apply"], "invoked side": ["outgoing.ts#departure", "outgoing.ts#outgoingRule.apply"] }, d10: ["kernel.ts#cancelledByDeparture"] },
    typedDelta: {
      parts: {
        "enclosing CompositeState": ["front.ts#closure.policy.enclosing", "delta.ts#leaveChecks.enclosing"],
        "Journey of a left stay": ["front.ts#closure.departure.orphaned", "delta.ts#leaveChecks.orphaned", "delta.ts#integrityProblems"],
        "contained scopes": ["front.ts#closure.departure.contained", "delta.ts#leaveChecks.contained", "delta.ts#integrityProblems"],
        "invoked side": ["front.ts#closure.cancellation.leaves", "delta.ts#leaveChecks.cancelled"]
      }
    },
    primitives: { parts: { "root of the source": ["lifecycle.ts#structuralRoot"], "scope of the root": ["lifecycle.ts#rootScope"], "invoked side": ["lifecycle.ts#close"] } }
  },
  "suspended-source protection": {
    kernel9a: { parts: { "suspended origin": ["kernel.ts#evaluate"], "leaving a retained source": ["kernel.ts#protectSuspended"] }, d10: ["kernel.ts#invocationBreach"] },
    typedDelta: { parts: { "suspended origin": ["front.ts#closure.integrity", "delta.ts#selectionProblems"], "leaving a retained source": ["front.ts#lifecycle.writesSuspendedSource"] }, d10: ["delta.ts#decided"] },
    primitives: { parts: { "suspended origin": ["kernel.ts#createPrimitives"], "leaving a retained source": ["lifecycle.ts#close"] }, d10: ["kernel.ts#observed"] }
  },
  "cancellation outcome": {
    kernel9a: { parts: { "invocation the source lies in": ["outgoing.ts#departure"], "the movement cancels it": ["outgoing.ts#outgoingRule.apply", "kernel.ts#cancelledBy"] }, d10: ["kernel.ts#cancelledByDeparture"] },
    typedDelta: { parts: { "the movement cancels it": ["front.ts#closure.cancellation.departed", "delta.ts#checks.cancel"] }, d10: ["delta.ts#decided"] },
    primitives: { parts: { "the movement cancels it": ["lifecycle.ts#close"] }, d10: ["kernel.ts#observed"] }
  },
  "completion and return evidence": {
    kernel9a: { parts: { "an own exit completes the invocation": ["scope.ts#completeExit", "walk.ts#returnedInvocation"], "the return": ["walk.ts#returnedInvocation"] }, d10: ["kernel.ts#invocationBreach"] },
    typedDelta: {
      parts: { "an own exit completes the invocation": ["front.ts#closure.local", "front.ts#completes", "delta.ts#checks.complete"], "the return": ["front.ts#closure.completion", "delta.ts#checks.return", "delta.ts#checks.resume"] },
      d10: ["delta.ts#decided"]
    },
    primitives: { parts: { "an own exit completes the invocation": ["lifecycle.ts#primitives.exit"], "the return": ["lifecycle.ts#close"] }, d10: ["kernel.ts#observed"] }
  },
  "footprint writes": {
    kernel9a: {
      parts: {
        "local movement": ["footprint.ts#localFootprint", "transition.ts#enterTarget"], composition: ["composition.ts#compositionRule.footprint", "composition.ts#compositionRule.apply"],
        invocation: ["invocation.ts#invocationRule.footprint", "invocation.ts#invocationRule.apply"], "scheduled continuations": ["footprint.ts#withExitContinuations"]
      }
    },
    typedDelta: { parts: { "written occurrences": ["front.ts#closure.footprint"], "scheduled continuations": ["front.ts#scheduled"] } },
    primitives: {
      parts: {
        "local movement": ["lifecycle.ts#primitives.enter"], exit: ["lifecycle.ts#primitives.exit"], composition: ["lifecycle.ts#primitives.select"],
        invocation: ["lifecycle.ts#primitives.suspend"], "scheduled continuations": ["footprint.ts#withExitContinuations"]
      }
    }
  },
  "destination collision": {
    kernel9a: { parts: { "occupied destination": ["outgoing.ts#unsupportedReason"] } },
    typedDelta: { parts: { "occupied destination": ["front.ts#lifecycle.occupiedDestination"] } },
    primitives: { parts: { "occupied destination": ["kernel.ts#stage9a.occupiedDestination"] } }
  }
};

const unitNames = (list: readonly Unit[]) => new Set(list.flatMap((unit) => units(unit).map(([name]) => `${short(unit)}#${name}`)));
console.log("\n## Stage 9a at equal scope: duplicated semantic decisions (units beyond one per part; the D10 check apart)");
const totals = new Map<Name, Readonly<{ duplicated: number; d10: number }>>();
for (const [decision, byImplementation] of Object.entries(decisions)) {
  for (const [name, { parts, d10 = [] }] of Object.entries(byImplementation) as [Name, Decided][]) {
    const known = unitNames(at9a[name]);
    const missing = [...Object.values(parts).flat(), ...d10].filter((unit) => !known.has(unit));
    if (missing.length) throw new Error(`${name} has no code unit ${missing.join(", ")}`);
    const duplicated = sum(Object.values(parts).map((list) => list.length - 1));
    const previous = totals.get(name) ?? { duplicated: 0, d10: 0 };
    totals.set(name, { duplicated: previous.duplicated + duplicated, d10: previous.d10 + d10.length });
    console.log(`${decision} | ${name} | duplicated ${duplicated} | ${Object.entries(parts).map(([part, list]) => `${part}: ${list.join(", ")}`).join("; ")}${d10.length ? ` | D10: ${d10.join(", ")}` : ""}`);
  }
}
console.log(`totals: ${[...totals].map(([name, total]) => `${name} duplicated ${total.duplicated}, with the D10 check ${total.duplicated + total.d10}`).join("; ")}`);

console.log("\n## Stage 9a at equal scope: construct-class tests per code unit");
for (const [name, list] of Object.entries(at9a)) {
  console.log(`${name}: ${list.flatMap((unit) => [...classTests(unit)].map(([member, count]) => `${short(unit)}#${member} ${count}`)).join(", ") || "none"}`);
}

/** The OutgoingTransition construct's own code units, by implementation: what a new departing producer parallels. */
const outgoingUnits: Readonly<Record<Name, readonly string[]>> = {
  kernel9a: ["departure", "unsupportedReason", "outgoingRule.footprint", "outgoingRule.apply"],
  typedDelta: ["constructs.outgoing"],
  primitives: ["producers.entry-transition"]
};
/** Functions a construct's units reference: those of the implementation's own files and the values those files import. */
function fanOut(list: readonly Unit[], names: readonly string[]): readonly string[] {
  const own = list.flatMap((unit) => units(unit).filter(([, node]) => isFunction(node)).map(([name]) => name.split(".").pop()!));
  const imported = list.flatMap((unit) => importedFrom(unit.path, (module) => module.startsWith("src/")));
  const callable = new Set([...own, ...imported]);
  const referenced = new Set<string>();
  for (const [name, node] of list.flatMap(units).filter(([name]) => names.includes(name))) {
    const visit = (item: ts.Node) => { if (isReference(item) && callable.has(item.text) && !names.some((own) => own.endsWith(item.text)) && item.text !== name) referenced.add(item.text); item.getChildren().forEach(visit); };
    visit(node);
  }
  return [...referenced].sort();
}
console.log("\n## Stage 9a at equal scope: the OutgoingTransition construct's fan-out (functions its own units reference)");
for (const [name, list] of Object.entries(at9a) as [Name, readonly Unit[]][]) {
  const references = fanOut(list, outgoingUnits[name]);
  console.log(`${name} (${outgoingUnits[name].join(", ")}): ${references.length} = ${references.join(", ")}`);
}
