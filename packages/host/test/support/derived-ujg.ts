// Shared test helper for running host tests against normative UJG fixtures without modifying those fixtures:
// copies a UJG document into a temp directory with authored materialisations stripped, and provides a stub
// materialising executor so tests run through the real `materialiseSuite` -> `validateSuite` / `runSuite` flow.
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parse, stringify } from "yaml";

const materializationTypes = new Set([
  "TransitionMaterialization", "FallbackTransitionMaterialization", "MoveStep", "ActivationStep", "ShortcutStep"
]);

/** Split a UJG document into nodes without materialisations and the extracted materialisation/step nodes. */
export function splitMaterializationsFromDocument<T extends { nodes?: Record<string, unknown>[] }>(
  document: T
): Readonly<{ stripped: T; materialisations: readonly Record<string, unknown>[] }> {
  const stepIds = new Set<string>();
  const kept: Record<string, unknown>[] = [];
  const extracted: Record<string, unknown>[] = [];
  for (const node of document.nodes ?? []) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.some((t) => materializationTypes.has(String(t)))) {
      const steps = Array.isArray(node.materializationSteps) ? node.materializationSteps : [];
      for (const step of steps) if (typeof step === "string") stepIds.add(step);
      extracted.push(node);
    } else {
      kept.push(node);
    }
  }
  const finalKept: Record<string, unknown>[] = [];
  for (const node of kept) {
    if (stepIds.has(String(node.id ?? node["@id"] ?? ""))) extracted.push(node);
    else finalKept.push(node);
  }
  return { stripped: { ...document, nodes: finalKept }, materialisations: extracted };
}

/** Strip authored TransitionMaterialization / FallbackTransitionMaterialization nodes and their steps from a UJG document object. */
export function stripMaterializationsFromDocument<T extends { nodes?: Record<string, unknown>[] }>(document: T): T {
  return splitMaterializationsFromDocument(document).stripped;
}

/** Write a copy of a UJG YAML-LD/JSON-LD fixture without authored materialisations into `dir`. */
export async function copyWithoutMaterializations(sourcePath: string, dir: string, fileName = basename(sourcePath)): Promise<string> {
  const text = await readFile(sourcePath, "utf8");
  const isJson = /^\s*[{[]/.test(text);
  const raw = (isJson ? JSON.parse(text) : parse(text)) as { nodes?: Record<string, unknown>[] };
  const stripped = stripMaterializationsFromDocument(raw);
  const target = join(dir, fileName);
  await writeFile(target, isJson ? JSON.stringify(stripped, null, 2) : stringify(stripped));
  return target;
}

/**
 * Reusable materialisation provider fragment for stub/simulated host test executors.
 * Derives one ActivationStep for the canonical modality so `materialiseSuite` generates a valid UJG document.
 */
export const stubMaterialisationSource = (executorExpr: string): string => `
  materialisation: {
    inputs: (settings) => ({ policy: { name: "stub", version: "1", options: {} }, platform: { name: settings?.name ?? "stub" } }),
    create(settings, context, deps) {
      const executor = ${executorExpr};
      return {
        executor,
        provider: {
          modalitiesFor: () => ["observability:keyboard", "observability:pointer", "urn:openuji:input:touch-tap", "urn:openuji:input:touch"],
          async derive(movement, modalities) {
            const declared = movement.operation.observation?.bindings?.[0]?.locators?.[0]?.id;
            const locator = declared ? { declared } : { role: "button", accessibleName: movement.operation.transition.id, features: {} };
            return {
              kind: "ways",
              ways: { canonical: { label: movement.operation.transition.id, modalityId: modalities.canonical, steps: [{ kind: "activation", locator }] }, fallbacks: [] },
              expectedStart: "stub-start", actualPosition: "stub-start"
            };
          },
          async search() { return { kind: "none", reason: "stub" }; },
          unusedOptions: () => []
        }
      };
    }
  }
`;
