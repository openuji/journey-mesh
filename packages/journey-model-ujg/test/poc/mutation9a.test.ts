// Text mutants at equal scope: every semantic primitive, closure branch, restriction, grounding entry and producer of
// the primitives, and every Stage 9a addition of the kernel-style baseline. A mutant is a copy of the mutated module
// and of the PoC modules that import it, in a temporary directory; everything else stays the unmutated original. It
// must fail one of the equal-scope checks, cheapest first: the acceptance suite, the faulty extensions, whole-corpus
// parity at Stage 9a and, for the primitives, parity at Stage 9.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { acceptance } from "./acceptance.js";
import { attempt, parityAtStage9, parityAtStage9a } from "./differential.js";
import { refusedAt } from "./faults.js";
import { buildCorpus, type FixtureCorpus } from "./harness.js";
import { production } from "./implementations.js";
import { loadModels, pocCorpus, type Models } from "./scenarios.js";
import { differs } from "./suites.js";

type Mutation = Readonly<{ file: string; find: string; replace: string }>;
/** The implementations with mutants: the typed delta's closure steps are mutated by mutation.test.ts. */
type Name = keyof typeof mutations;
type Mutant = Readonly<{ implementations: typeof import("./implementations.js"); faults: typeof import("./faults.js") }>;

const poc = fileURLToPath(new URL(".", import.meta.url));
const specifiers = /(from\s+)"(\.{1,2}\/[^"]+)"/g;
const sourceOf = (from: string, specifier: string) => resolve(dirname(from), specifier).replace(/\.js$/, ".ts");

/** The mutated module and every PoC module that imports it, directly or not. */
async function dependents(file: string): Promise<ReadonlySet<string>> {
  const modules = (await readdir(poc, { recursive: true })).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((name) => join(poc, name));
  const imports = await Promise.all(modules.map(async (path) => [path, [...(await readFile(path, "utf8")).matchAll(specifiers)].map((match) => sourceOf(path, match[2]))] as const));
  const copied = new Set([join(poc, file)]);
  for (let size = 0; size !== copied.size; ) {
    size = copied.size;
    for (const [path, targets] of imports) if (targets.some((target) => copied.has(target))) copied.add(path);
  }
  return copied;
}

function mutate(text: string, { file, find, replace }: Mutation): string {
  assert.equal(text.split(find).length, 2, `${file} must contain the mutated text exactly once: ${find}`);
  return text.replace(find, () => replace);
}

/** Runs `use` on the mutant's copies, then removes them. */
async function withMutant<T>(mutation: Mutation, use: (mutant: Mutant) => T): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "poc-mutant-"));
  try {
    const copied = await dependents(mutation.file);
    for (const path of copied) {
      const text = await readFile(path, "utf8");
      const own = path === join(poc, mutation.file) ? mutate(text, mutation) : text;
      const linked = own.replace(specifiers, (whole, keyword: string, specifier: string) =>
        (copied.has(sourceOf(path, specifier)) ? whole : `${keyword}"${resolve(dirname(path), specifier)}"`));
      const target = join(directory, relative(poc, path));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, linked);
    }
    const load = (name: string) => import(pathToFileURL(join(directory, name)).href);
    return use({ implementations: await load("implementations.ts"), faults: await load("faults.ts") });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const lifecycle = "primitives/lifecycle.ts";
const kernel = "primitives/kernel.ts";
const movement = "primitives/movement.ts";
const outgoing = "kernel9a/outgoing.ts";
const baseline = "kernel9a/kernel.ts";

const mutations = {
  primitives: {
    "enter writes only the moved occurrence": { file: lifecycle, find: "writes: subtree(before, journeyOccurrence(before, occurrence)), departs: []", replace: "writes: [occurrence], departs: []" },
    "enter changes nothing": { file: lifecycle, find: "enter: (configuration) => replaceVertex(model, configuration, occurrence, { vertex, ...(selection ? { selection } : {}) })", replace: "enter: still" },
    "exit never completes an invocation": { file: lifecycle, find: "return journey.invokedFrom\n", replace: "return false\n" },
    "exit departs without stating its completion": { file: lifecycle, find: "departs: [journey], completes: { occurrence, exit }, enter: still", replace: "departs: [journey], enter: still" },
    "exit schedules no continuation": { file: lifecycle, find: "scheduled: [...withExitContinuations(model, before, { source: occurrence, target: exit }, { reads: new Set(), writes: new Set() }).writes]", replace: "scheduled: []" },
    "exit of a root Journey changes nothing": { file: lifecycle, find: "enter: (configuration) => exitJourney(configuration, occurrence, exit)", replace: "enter: still" },
    "select reads only the source": { file: lifecycle, find: "reads: [candidate.source, occurrence]", replace: "reads: [candidate.source]" },
    "select writes the whole sibling subtree": { file: lifecycle, find: "writes: target.vertex === vertex ? [occurrence] : subtree(before, target)", replace: "writes: subtree(before, target)" },
    "select changes nothing": { file: lifecycle, find: "enter: (configuration) => selectVertex(model, configuration, occurrence, { vertex, entry })", replace: "enter: still" },
    "suspend records no invocation": { file: lifecycle, find: "enterRoot(world, configuration, entry!, edge)", replace: "enterRoot(world, configuration, entry!)" },
    "suspend writes nothing": { file: lifecycle, find: "reads: [occurrence], writes: [occurrence], departs: []", replace: "reads: [occurrence], writes: [], departs: []" },
    "depart leaves nothing": { file: lifecycle, find: "departs: [journeyOccurrence(world.before, occurrence)]", replace: "departs: []" },
    "depart enters nothing": { file: lifecycle, find: "enterRoot(world, configuration, entry!)\n", replace: "configuration\n" },
    "the structural root is the occurrence itself": { file: lifecycle, find: "    current = journeyOccurrence(configuration, parent);\n", replace: "    break;\n" },
    "every root scope is a root Journey": { file: lifecycle, find: "(configuration: Configuration, root: JourneyOccurrence) => root.parentScope === undefined", replace: "(configuration: Configuration, root: JourneyOccurrence) => true" },
    "cancellation keeps the retained source": { file: lifecycle, find: "      queue.push(sourceOf(before, invoked));\n", replace: "" },
    "completion counts as cancellation": { file: lifecycle, find: "left.has(item.id) && item.id !== effect.completes?.occurrence && !cancelled.has(item.id)", replace: "left.has(item.id) && !cancelled.has(item.id)" },
    "a departed scope is its root only": { file: lifecycle, find: "for (const id of rootScope(before, root).journeys) left.add(id);", replace: "left.add(root.id);" },
    "departed scopes are not written": { file: lifecycle, find: "const writes = new Set([...effect.writes, ...left]);", replace: "const writes = new Set(effect.writes);" },
    "no completion outcome": { file: lifecycle, find: "    if (invoked.id === effect.completes?.occurrence) return { kind: \"completed\", invocationReturn: { edge, source: vertex, exit: effect.completes.exit } };\n", replace: "" },
    "no cancellation outcome": { file: lifecycle, find: "    if (cancelled.has(invoked.id)) return { kind: \"cancelled\" };\n", replace: "" },
    "no source-side outcome": { file: lifecycle, find: "return writes.has(source) ? { kind: \"sourceLeft\", source } : { kind: \"preserved\" };", replace: "return { kind: \"preserved\" };" },
    "application leaves no departed scope": { file: lifecycle, find: "calculation.enter(calculation.departed.reduce((configuration, root) => rootScope(before, root).remove(configuration), before))", replace: "calculation.enter(before)" },
    "a local exit target is entered": { file: movement, find: "  if (model.vertices.get(target)?.kind === \"exit\") return { kind: \"exit\", occurrence: candidate.source, exit: target };\n", replace: "" },
    "a local entry selection is dropped": { file: movement, find: "...(owner ? { selection: new Map([[owner, candidate.toEntry!]]) } : {})", replace: "" },
    "composition selects the source": { file: movement, find: "{ kind: \"select\", occurrence: candidate.targetJourney,", replace: "{ kind: \"select\", occurrence: candidate.source," },
    "invocation departs": { file: movement, find: "invocation: ({ candidate }) => ({ kind: \"suspend\"", replace: "invocation: ({ candidate }) => ({ kind: \"depart\"" },
    "OutgoingTransition suspends": { file: movement, find: "\"entry-transition\": ({ candidate }) => ({ kind: \"depart\"", replace: "\"entry-transition\": ({ candidate }) => ({ kind: \"suspend\", edge: candidate.edge" },
    "enter is always grounded": { file: kernel, find: "occurrence === candidate.source && vertex === candidate.target && !model.entryTransitions.has(candidate.edge) && model.vertices.get(vertex)?.kind !== \"exit\",", replace: "true," },
    "exit is always grounded": { file: kernel, find: "occurrence === candidate.source && exit === candidate.target\n    && model.transitions.get(candidate.edge)?.kind === \"transition\" && model.journeys.get(journeyOccurrence(before, occurrence).journey)!.exits.includes(exit),", replace: "true," },
    "select is always grounded": { file: kernel, find: "entryKind(world) === \"composition\"\n    && occurrence === world.candidate.targetJourney && vertex === world.candidate.target && entry === world.candidate.toEntry,", replace: "true," },
    "suspend is always grounded": { file: kernel, find: "entryKind(world) === \"invoking\"\n    && occurrence === world.candidate.source && edge === world.candidate.edge && entry === world.candidate.toEntry,", replace: "true," },
    "depart is always grounded": { file: kernel, find: "entryKind(world) === \"outgoing\" && occurrence === world.candidate.source && entry === world.candidate.toEntry", replace: "true" },
    "ungrounded movement is authorized": { file: kernel, find: "(grounded(world, movement) ? undefined :", replace: "(true ? undefined :" },
    "a silent producer is authorized": { file: kernel, find: "(candidate.supported ? `${at(world)}: no movement is stated for a supported candidate` : undefined)", replace: "undefined" },
    "a suspended source originates movements": { file: kernel, find: "return discover(model, before).filter((candidate) => !suspended.has(candidate.sourceVertex));", replace: "return discover(model, before);" },
    "any destination is free": { file: kernel, find: "if (movement?.kind !== \"depart\") return undefined;", replace: "return undefined;" },
    "no departed root is re-entered": { file: kernel, find: "const reentered = new Set(departed.filter((root) => root.parentScope === undefined).map((root) => root.id));", replace: "const reentered = new Set<string>();" },
    "source-side cancellation is performed": { file: kernel, find: "const [first] = outcomes(calculation, \"sourceLeft\");\n    if (!first) return undefined;", replace: "return undefined;" },
    "the invocation scope constrains nothing": { file: kernel, find: "if (scope) return { denial: { kind: \"constraint\"", replace: "if (false) return { denial: { kind: \"constraint\"" },
    "a restricted candidate is permitted": { file: kernel, find: "if (!assessment.candidate.supported) return", replace: "if (false) return" },
    "a required continuation takes no precedence": { file: kernel, find: "return required.length && !find(required, canonical) ?", replace: "return false ?" },
    "the footprint omits scheduled writes": { file: kernel, find: "writes: new Set([...calculation.writes, ...calculation.scheduled])", replace: "writes: calculation.writes" },
    "no D10 check after application": { file: kernel, find: "      assertInvocations(canonical, before, after, calculation);\n", replace: "" },
    "evidence omits the invocation return": { file: kernel, find: "...(completed ? { invocationReturn: completed.invocationReturn } : {})", replace: "" }
  },
  kernel9a: {
    "the Stage 9 cancellation refusal is restored": {
      file: outgoing, find: "  const destination = model.entries.get(edge.toEntry)!.journey;\n",
      replace: "  if (invoked) return `${at}: leaving active invocation ${invoked.invokedFrom!.edge} (${invoked.id}) would cancel it; invocation cancellation is not supported`;\n  const destination = model.entries.get(edge.toEntry)!.journey;\n"
    },
    "the departure leaves the invocation in place": { file: outgoing, find: "journeys: invoked ? [...scope, ...subtree(configuration, invoked)] : scope", replace: "journeys: scope" },
    "the invoked Journey is not re-entered": { file: outgoing, find: "...(invoked ? [invoked.id] : [])", replace: "" },
    "the retained source's root is not re-entered": { file: outgoing, find: "...(root.parentScope === undefined ? [root.id] : []), ", replace: "" },
    "apply keeps the invoked Journey": { file: outgoing, find: "const cancelled = invoked ? removeJourney(left, invoked.id) : left;", replace: "const cancelled = left;" },
    "no invocation is cancelled on purpose": { file: baseline, find: "candidate.rule === outgoingRule.rule ? departure(configuration, candidate.source).invoked?.id : undefined", replace: "undefined" },
    "protection has no exemption": { file: baseline, find: "if (blocker && blocker.scope !== cancelled)", replace: "if (blocker)" },
    "D10 refuses cancellation by departure": { file: baseline, find: "return cancelledByDeparture(model, before, after, invoked, candidate) ? undefined :", replace: "return false ? undefined :" },
    "cancellation needs no OutgoingTransition": { file: baseline, find: "const declared = model.entryTransitions.get(candidate.edge)?.kind === \"outgoing\";", replace: "const declared = true;" },
    "cancellation needs no source inside the invocation": { file: baseline, find: "const inside = ancestry(before, candidate.source).some((item) => item.id === invoked.id);", replace: "const inside = true;" },
    "cancellation needs no departed source": { file: baseline, find: "const sourceLeft = ![...after.journeys.values()].some((item) => item.vertexOccurrence === invoked.invokedFrom!.source);", replace: "const sourceLeft = true;" },
    "cancellation needs no departed scope": { file: baseline, find: " && departure(before, candidate.source).journeys.every((id) => !after.journeys.has(id))", replace: "" }
  }
} as const satisfies Partial<Record<keyof typeof refusedAt, Readonly<Record<string, Mutation>>>>;

/** Mutants no equal-scope check can kill, with the reason; each must keep surviving, or leave this list. */
const survivors: { readonly [N in Name]: Readonly<Partial<Record<keyof (typeof mutations)[N], string>>> } = {
  primitives: {
    "no D10 check after application": "verification only: the calculation decides every invocation's outcome, so no correct primitive makes application disagree with it"
  },
  kernel9a: {
    "cancellation needs no source inside the invocation": "no check departs through an OutgoingTransition from outside an invocation and also removes it",
    "cancellation needs no departed source": "the condition is reached only when the retained source changed, which every reaching fault does by removing it",
    "cancellation needs no departed scope": "no check removes the source and the invoked Journey but keeps part of the departure's root scope"
  }
};

let models: Models;
let corpus: readonly FixtureCorpus[];
before(async () => {
  models = await loadModels();
  corpus = [...await buildCorpus(), ...await pocCorpus(models)];
});

type Check = (mutant: Mutant, name: Name) => readonly string[];
const shared: Readonly<Record<string, Check>> = {
  acceptance: ({ implementations }, name) => acceptance(implementations.implementations[name], models),
  faults: ({ faults }, name) => differs("refusals", faults.refusals(name, models), refusedAt[name]),
  "parity at Stage 9a": ({ implementations }, name) => parityAtStage9a(production, [implementations.implementations[name]], corpus, 1).mismatches
};
const checks: Readonly<Record<Name, Readonly<Record<string, Check>>>> = {
  primitives: {
    ...shared,
    authorization: ({ faults }) => differs("misdirections", faults.misdirections(models), Object.fromEntries(Object.keys(faults.misdirected).map((intent) => [intent, "before application"]))),
    "parity at Stage 9": ({ implementations }) => parityAtStage9(production, implementations.primitivesAtStage9, corpus, 1)
  },
  kernel9a: shared
};

/** The first check a mutant fails, with its first failure. */
function killedBy(mutant: Mutant, name: Name): string | undefined {
  for (const [check, run] of Object.entries(checks[name])) {
    const [failure] = attempt(() => run(mutant, name));
    if (failure) return `${check}: ${failure}`;
  }
  return undefined;
}

for (const name of Object.keys(mutations) as Name[]) {
  describe(`${name} mutants`, () => {
    for (const [mutant, mutation] of Object.entries(mutations[name]) as [string, Mutation][]) {
      const survives = (survivors[name] as Readonly<Record<string, string>>)[mutant];
      it(survives ? `${mutant} survives: ${survives}` : mutant, async (t) => {
        const killer = await withMutant(mutation, (loaded) => killedBy(loaded, name));
        t.diagnostic(`killed by ${killer?.slice(0, 160)}`);
        if (survives) assert.equal(killer, undefined, `${name}: "${mutant}" is killed now; drop it from the survivors`);
        else assert.ok(killer, `${name}: "${mutant}" passes every equal-scope check`);
      });
    }
  });
}
