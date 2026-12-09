// Prints the measurements REPORT.md quotes: code lines, invocation-reasoning places and construct-class tests over
// both whole forms and the current code they would replace, and the declarative rule dependency graph.
// Run from packages/journey-model-ujg: node --import tsx test/poc/measure.ts
import { readFileSync } from "node:fs";
import ts from "typescript";

import { load, parseRule, type Program } from "./declarative/engine.js";
import { signatureOf } from "./declarative/front.js";
import * as ruleGroups from "./declarative/rules.js";
import { constructRelations } from "./relations.js";
import { closure, constructs, verdicts } from "./typed/front.js";

const source = (path: string) => new URL(`../../${path}`, import.meta.url);

/** A measured unit: a whole file, or the named top-level declarations of one. */
type Unit = Readonly<{ path: string; names?: readonly string[] }>;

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

/** Named code units: top-level functions and declarations, with an object literal's members as units of their own. */
function units(unit: Unit): readonly (readonly [string, ts.Node])[] {
  return statements(unit).flatMap((node): (readonly [string, ts.Node])[] => {
    const file = node.getSourceFile();
    if (!ts.isVariableStatement(node)) return [[(node as ts.NamedDeclaration).name?.getText(file) ?? "?", node]];
    return node.declarationList.declarations.flatMap((item): (readonly [string, ts.Node])[] => {
      const value = item.initializer && unwrap(item.initializer);
      const members = value && ts.isObjectLiteralExpression(value) ? value.properties.filter((member) => !ts.isSpreadAssignment(member)) : [];
      return members.length ? members.map((member) => [`${item.name.getText(file)}.${member.name!.getText(file)}`, member] as const) : [[item.name.getText(file), item]];
    });
  });
}

const isFunction = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
  || ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && !!node.initializer && (ts.isArrowFunction(unwrap(node.initializer)) || ts.isFunctionExpression(unwrap(node.initializer))))
  || ts.isShorthandPropertyAssignment(node);

/** Functions and the calls between them: an identifier in one function naming another function of the measured files. */
function dependencyGraph(list: readonly Unit[]): Readonly<{ nodes: number; edges: number }> {
  const all = list.flatMap(units).filter(([, node]) => isFunction(node));
  const simple = (name: string) => name.split(".").pop()!.replaceAll("\"", "");
  const names = new Set(all.map(([name]) => simple(name)));
  let edges = 0;
  for (const [name, node] of all) {
    const referenced = new Set<string>();
    const visit = (item: ts.Node) => {
      if (ts.isIdentifier(item) && names.has(item.text) && item.text !== simple(name)) referenced.add(item.text);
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
  const classes = /^"(transition|adjacent|composition|outgoing|invoking|exit-continuation|entry-transition|invocation|state-collection)"$/;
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
