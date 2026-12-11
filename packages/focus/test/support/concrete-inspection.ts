import { UjgCompileError, type CompileUjgJourneyPlanOptions } from "@journey-mesh/model-ujg";
import type { Resolver } from "@journey-mesh/model-ujg/extension";
import { inspectEdCompilation } from "../../../model-ujg/src/inspection.js";
import { sameAddress, type Address } from "../../../model-ujg/src/semantics/concrete.js";
import type { ConcreteObjective } from "../../../model-ujg/src/semantics/witness.js";
import { edge, file, graph, layout, row } from "../../../model-ujg/test/support/concrete-browser.js";
import { findPath } from "../../src/search.js";

export const shortcut = (key: string): Address => ["main", ...row("shortcut", key)];
export const optionsOf = (key: string): Address => [`main/actions/${key}`, ...row("options", "menu")];
export const formOf = (key: string): Address => [`main/actions/${key}/dialog`, ...row("form", "form")];
export const objective = (name: string, from: Address, to: Address): ConcreteObjective => ({ edge: edge(name), from, to });
export const session = { personaId: "urn:p:browser", touchpointId: "urn:tp:browser" };

export const resolver: Resolver = { name: "target", resolve(input) {
  const { edge, from, to } = input.objective!;
  const entry = sameAddress(from, shortcut("B")) ? "urn:e:shortcut" : "urn:e:file";
  const result = findPath(input, { session, open: { entry } }, step => {
    const resumed = step.invocationReturn?.source;
    const arrived = resumed ? step.after.stays?.[resumed] : step.candidate.concrete?.to;
    return step.candidate.edge === edge && sameAddress(step.candidate.concrete?.from, from) && sameAddress(arrived, to);
  }, { maxDepth: 10, maxConfigurations: 100 });
  if ("found" in result) return [{ name: "selected movement", steps: result.found }];
  throw new UjgCompileError("unsupported-feature", result.blocked.map(b => b.detail).join("; ") || "No path to selected member");
} };

export const options: CompileUjgJourneyPlanOptions = {
  resolver: { use: resolver.name }, resolvers: { [resolver.name]: resolver },
  checks: ["destination"], checkProviders: { destination: { checks: ({ moves }) => {
    const last = moves.at(-1)!;
    return [{ kind: "inspect-destination", after: last.ref, target: last.ref }];
  } } }
};

export function examples(revision: "L1" | "L2") {
  return inspectEdCompilation(graph, layout(revision), "main", [
    objective("neighbor", file("B"), file("C")),
    objective("jump", shortcut("B"), shortcut("S")), objective("jump", shortcut("B"), shortcut("T")),
    objective("continue", file("B"), file(revision === "L1" ? "C" : "A")),
    objective("done", formOf("C"), optionsOf("C")), objective("self", shortcut("B"), shortcut("B"))
  ], options);
}
