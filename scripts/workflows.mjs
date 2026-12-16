// Rule 15: regression CI workflows (and scripts they invoke) must never invoke `materialise`.
// Explicit, separately invoked preparation workflows triggered solely by `workflow_dispatch` are permitted.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

const workflowFile = /\.ya?ml$/;
const materialiseCall = /\b(?:journey-mesh\s+materialise|materialise(?::[\w-]+)?)\b/;

function isExplicitPreparation(source) {
  const parsed = parse(source);
  const on = parsed && typeof parsed === "object" ? parsed.on : undefined;
  const triggers = typeof on === "string" ? [on] : Array.isArray(on) ? on : on && typeof on === "object" ? Object.keys(on) : [];
  return triggers.length > 0 && triggers.every((trigger) => trigger === "workflow_dispatch");
}

function findMaterialiseLines(source) {
  const hits = [];
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const code = raw.replace(/(^|\s)#.*$/, "");
    if (materialiseCall.test(code)) hits.push(index + 1);
  }
  return hits;
}

/** Check a map of `{ filename: content }` representing `.github/workflows/` entries. */
export function workflowViolations(entries) {
  const violations = [];
  const manualScripts = new Set();
  const regressionScripts = new Set();
  const scripts = Object.keys(entries).filter((name) => name.endsWith(".sh"));

  for (const [name, source] of Object.entries(entries)) {
    if (!workflowFile.test(name)) continue;
    const explicit = isExplicitPreparation(source);
    const active = source.split(/\r?\n/).map((line) => line.replace(/(^|\s)#.*$/, "")).join("\n");
    for (const script of scripts) {
      if (active.includes(script)) (explicit ? manualScripts : regressionScripts).add(script);
    }
    if (explicit) continue;
    for (const line of findMaterialiseLines(source)) {
      violations.push({ file: name, line, message: "regression CI workflow invokes materialise; move preparation to an explicit workflow_dispatch-only workflow" });
    }
  }

  for (const script of scripts) {
    if (manualScripts.has(script) && !regressionScripts.has(script)) continue;
    for (const line of findMaterialiseLines(entries[script])) {
      violations.push({ file: script, line, message: "CI script reachable from regression workflows invokes materialise" });
    }
  }
  return violations;
}

export async function checkWorkflows(directory) {
  const names = (await readdir(directory).catch(() => [])).filter((name) => workflowFile.test(name) || name.endsWith(".sh")).sort();
  const entries = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(join(directory, name), "utf8")])));
  return workflowViolations(entries).map((hit) => ({ ...hit, file: join(directory, hit.file) }));
}
