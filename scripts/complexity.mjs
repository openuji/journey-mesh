/**
 * AST-based code complexity and nesting guard for `packages/*\/src/**\/*.ts`.
 * Enforced by `pnpm lint` (`scripts/lint.mjs`). Pre-existing legacy offenders
 * are ratcheted in `scripts/complexity-baseline.json`: new violations and
 * regressions fail lint; values may only decrease.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import ts from "typescript";

export const complexityLimits = Object.freeze({
  complexity: 12,
  depth: 3,
  lines: 60,
  booleanFlags: 0
});

const metricNames = Object.keys(complexityLimits);

const functionKinds = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor
]);

const nestingKinds = new Set([
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.SwitchStatement,
  ts.SyntaxKind.TryStatement
]);

const branchKinds = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ConditionalExpression
]);

const branchOperators = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken
]);

const isFunctionLike = (node) => functionKinds.has(node.kind);

function isNestingNode(node) {
  if (ts.isIfStatement(node)) {
    // Treat `else if` as the same nesting level as its parent `if`.
    return !(node.parent && ts.isIfStatement(node.parent) && node.parent.elseStatement === node);
  }
  return nestingKinds.has(node.kind);
}

function branchIncrement(node) {
  if (branchKinds.has(node.kind)) return 1;
  if (ts.isCaseClause(node) && node.statements.length > 0) return 1;
  if (ts.isBinaryExpression(node) && branchOperators.has(node.operatorToken.kind)) return 1;
  return 0;
}

function functionName(node, sourceFile) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `<anonymous:${line + 1}>`;
}

function enclosingClassName(node) {
  let current = node.parent;
  while (current) {
    if (ts.isClassDeclaration(current) && current.name) return current.name.text;
    current = current.parent;
  }
  return undefined;
}

function qualifiedName(node, sourceFile) {
  const base = functionName(node, sourceFile);
  if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)
    || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    const owner = enclosingClassName(node);
    if (owner) return `${owner}.${base}`;
  }
  return base;
}

function countBooleanFlags(fn) {
  if (fn.parameters.length < 2) return 0;
  let count = 0;
  for (const param of fn.parameters) {
    const typedBool = param.type?.kind === ts.SyntaxKind.BooleanKeyword;
    const defaultBool = param.initializer?.kind === ts.SyntaxKind.TrueKeyword
      || param.initializer?.kind === ts.SyntaxKind.FalseKeyword;
    if (typedBool || defaultBool) count++;
  }
  return count;
}

function measureFunction(fn, sourceFile) {
  let complexity = 1;
  let maxDepth = 0;

  function walk(node, depth) {
    if (node !== fn && isFunctionLike(node)) return;
    complexity += branchIncrement(node);
    const nextDepth = isNestingNode(node) ? depth + 1 : depth;
    if (nextDepth > maxDepth) maxDepth = nextDepth;
    ts.forEachChild(node, (child) => walk(child, nextDepth));
  }

  if (fn.body) walk(fn.body, 0);
  const start = sourceFile.getLineAndCharacterOfPosition(fn.getStart(sourceFile)).line;
  const end = sourceFile.getLineAndCharacterOfPosition(fn.getEnd()).line;
  return { complexity, depth: maxDepth, lines: end - start + 1, booleanFlags: countBooleanFlags(fn) };
}

async function listTypeScriptSources(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await listTypeScriptSources(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) result.push(full);
  }
  return result;
}

export async function analyzeComplexity(root) {
  const packagesDir = join(root, "packages");
  const packageNames = (await readdir(packagesDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const offenders = new Map();

  for (const name of packageNames) {
    const files = (await listTypeScriptSources(join(packagesDir, name, "src"))).sort();
    for (const file of files) {
      const text = await readFile(file, "utf8");
      const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const rel = relative(root, file).split(sep).join("/");
      const seenNames = new Map();

      function visit(node) {
        if (isFunctionLike(node)) {
          const rawName = qualifiedName(node, sourceFile);
          const count = (seenNames.get(rawName) ?? 0) + 1;
          seenNames.set(rawName, count);
          const key = `${rel}#${count === 1 ? rawName : `${rawName}#${count}`}`;
          const metrics = measureFunction(node, sourceFile);
          const exceeded = {};
          for (const metric of metricNames) {
            if (metrics[metric] > complexityLimits[metric]) exceeded[metric] = metrics[metric];
          }
          if (Object.keys(exceeded).length) offenders.set(key, exceeded);
        }
        ts.forEachChild(node, visit);
      }

      visit(sourceFile);
    }
  }
  return offenders;
}

export async function checkComplexity(root, baselinePath) {
  const baseline = JSON.parse(await readFile(baselinePath, "utf8").catch(() => "{}"));
  const offenders = await analyzeComplexity(root);
  const violations = [];

  for (const [key, metrics] of offenders) {
    const allowed = baseline[key];
    for (const [metric, actual] of Object.entries(metrics)) {
      const cap = allowed?.[metric] ?? complexityLimits[metric];
      if (actual > cap) violations.push(`${key}: ${metric} is ${actual} (limit ${cap})`);
    }
  }
  for (const [key, allowed] of Object.entries(baseline)) {
    const actualMetrics = offenders.get(key);
    if (!actualMetrics) {
      violations.push(`${key}: stale baseline entry — remove from scripts/complexity-baseline.json`);
      continue;
    }
    for (const [metric, cap] of Object.entries(allowed)) {
      const actual = actualMetrics[metric];
      if (actual === undefined || actual < cap) {
        violations.push(`${key}: ${metric} improved to ${actual ?? `<= ${complexityLimits[metric]}`} (baseline ${cap}) — tighten scripts/complexity-baseline.json`);
      }
    }
  }
  return { violations, offenders };
}
