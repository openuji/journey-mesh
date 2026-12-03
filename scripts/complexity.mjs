/**
 * AST-based code complexity guard for `packages/*\/src/**\/*.ts`.
 * Enforced by `pnpm lint` (`scripts/lint.mjs`).
 *
 * - Cyclomatic complexity regressions are hard failures, ratcheted via
 *   `scripts/complexity-baseline.json` (which accepts an optional `reason`
 *   string for justified exceptions).
 * - Nesting depth and function length are reported as non-blocking advisory
 *   warnings (run `node scripts/complexity.mjs --warnings` to inspect them).
 * - Boolean control flags are review guidance in `AGENTS.md`, not a blanket
 *   syntactic lint rule.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const complexityLimits = Object.freeze({
  complexity: 12,
  depth: 3,
  lines: 60
});

export const enforcedMetrics = Object.freeze(["complexity"]);
export const advisoryMetrics = Object.freeze(["depth", "lines"]);

const metricNames = [...enforcedMetrics, ...advisoryMetrics];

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

function localFunctionName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (parent && ts.isCallExpression(parent)) {
    if (ts.isPropertyAccessExpression(parent.expression)) return `<callback:${parent.expression.name.text}>`;
    if (ts.isIdentifier(parent.expression)) return `<callback:${parent.expression.text}>`;
  }
  return "<anonymous>";
}

function enclosingClassName(node) {
  let current = node.parent;
  while (current) {
    if (ts.isClassDeclaration(current) && current.name) return current.name.text;
    current = current.parent;
  }
  return undefined;
}

function enclosingFunctionName(node) {
  let current = node.parent;
  while (current) {
    if (isFunctionLike(current)) return qualifiedName(current);
    current = current.parent;
  }
  return undefined;
}

function qualifiedName(node) {
  const base = localFunctionName(node);
  if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)
    || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    const owner = enclosingClassName(node);
    if (owner) return `${owner}.${base}`;
  }
  if (base.startsWith("<")) {
    const enclosing = enclosingFunctionName(node);
    if (enclosing) return `${enclosing}.${base}`;
  }
  return base;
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
  return { complexity, depth: maxDepth, lines: end - start + 1 };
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
          const rawName = qualifiedName(node);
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
  const warnings = [];

  for (const [key, metrics] of offenders) {
    const allowed = baseline[key];
    for (const metric of enforcedMetrics) {
      const actual = metrics[metric];
      if (actual === undefined) continue;
      const cap = allowed?.[metric] ?? complexityLimits[metric];
      if (actual > cap) violations.push(`${key}: ${metric} is ${actual} (limit ${cap})`);
    }
    for (const metric of advisoryMetrics) {
      const actual = metrics[metric];
      if (actual !== undefined) warnings.push(`${key}: ${metric} is ${actual} (advisory limit ${complexityLimits[metric]})`);
    }
  }
  for (const [key, allowed] of Object.entries(baseline)) {
    const actualMetrics = offenders.get(key);
    const tracked = enforcedMetrics.filter((metric) => typeof allowed?.[metric] === "number");
    if (!tracked.length) {
      violations.push(`${key}: baseline entry tracks no enforced metrics — remove from scripts/complexity-baseline.json`);
      continue;
    }
    if (!actualMetrics || tracked.every((metric) => actualMetrics[metric] === undefined)) {
      violations.push(`${key}: stale baseline entry — remove from scripts/complexity-baseline.json`);
      continue;
    }
    for (const metric of tracked) {
      const cap = allowed[metric];
      const actual = actualMetrics[metric];
      if (actual === undefined || actual < cap) {
        violations.push(`${key}: ${metric} improved to ${actual ?? `<= ${complexityLimits[metric]}`} (baseline ${cap}) — tighten scripts/complexity-baseline.json`);
      }
    }
  }
  return { violations, warnings, offenders };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { violations, warnings } = await checkComplexity(root, join(root, "scripts/complexity-baseline.json"));
  if (process.argv.includes("--warnings") && warnings.length) {
    console.log(`Advisory complexity warnings (${warnings.length}):\n${warnings.map((warning) => `  - ${warning}`).join("\n")}`);
  }
  if (violations.length) {
    console.error(`Complexity violations (${violations.length}):\n${violations.map((violation) => `  - ${violation}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`complexity: 0 violations, ${warnings.length} advisory warning(s)`);
}
