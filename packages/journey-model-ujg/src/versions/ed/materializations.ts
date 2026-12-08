// Declares discovered paths in an editor's-draft document, so that a found path becomes model content an author
// reviews like any other. It writes only what a discovery reported: one TransitionMaterialization per transition and
// input modality, its steps linked by `previousStep`, with absolute IRIs that read the same under any `@base`.
// Discovery reports no source State, so a found path is never written as source-specific; an author can narrow it.
import { keyboardInputModalityId, keyboardTextEntryInputModalityId, pointerInputModalityId } from "@openuji/journey-execution-model";
import type { DiscoveredMaterialization, DiscoveredMaterializationStep, MaterializationWrite } from "@openuji/journey-plugin";

import type { UjgJsonDocument, UjgNode } from "../../document.js";
import { contextRoot } from "./terms.js";
import { parseEdDocument } from "./vocabulary.js";

type Json = Record<string, unknown>;
type Keys = Readonly<{ id: string; type: string }>;

const suffixes: Readonly<Record<string, string>> = { [keyboardInputModalityId]: "keyboard", [pointerInputModalityId]: "pointer", [keyboardTextEntryInputModalityId]: "text-entry" };
const labels: Readonly<Record<string, string>> = { keyboard: "Keyboard path", pointer: "Point at it and press", "text-entry": "Focus moves to the field" };
const transitionTypes = ["Transition", "CompositionTransition", "InvokingTransition"];

const types = (node: UjgNode): unknown[] => [node["@type"]].flat();
const slug = (value: string) => value.replace(/[^A-Za-z0-9._:-]+/g, "-");
const transitionName = (id: string) => slug(id.replace(/^.*[/#]/, "").replace(/^urn:(transition:)?/, ""));
/** Standard modalities and move kinds as the ED contexts spell them: `observability:keyboard` is `ujgobservability:keyboard`. */
const documentIri = (id: string) => /^(observability|operability):/.test(id) ? `ujg${id}` : id;

export function declareEdMaterializations(document: unknown, found: readonly DiscoveredMaterialization[]): { document: UjgJsonDocument; writes: MaterializationWrite[] } {
  if (!document || typeof document !== "object" || !Array.isArray((document as Json).nodes)) throw new Error("A UJG document with a nodes array is required");
  const result = structuredClone(document) as Json & { nodes: Json[] };
  const keys: Keys = "@id" in result ? { id: "@id", type: "@type" } : { id: "id", type: "type" };
  const writes: MaterializationWrite[] = [];
  for (const entry of found) {
    const write = declare(result, keys, entry);
    if (write) writes.push(write);
  }
  if (writes.some((write) => write.outcome === "added" || write.outcome === "replaced")) includeOperabilityContext(result);
  return { document: result as unknown as UjgJsonDocument, writes };
}

/** A finding that writes something: a found path with steps, or a rediscovery that removes the path it replaces. */
const actionable = (entry: DiscoveredMaterialization) =>
  (entry.status === "at-target" && entry.replaces !== undefined) || (entry.status === "found" && !!entry.steps?.length);

const kept = (entry: DiscoveredMaterialization, note: string): MaterializationWrite => ({ transitionId: entry.transitionId, modalityId: entry.modalityId, outcome: "kept", note });

function declare(result: Json & { nodes: Json[] }, keys: Keys, entry: DiscoveredMaterialization): MaterializationWrite | undefined {
  if (!actionable(entry)) return undefined;
  const nodes = new Map(parseEdDocument(structuredClone(result)).nodes!.map((node) => [node["@id"], node]));
  const transition = nodes.get(entry.transitionId);
  if (!transition || !types(transition).some((type) => transitionTypes.includes(type as string))) return undefined;
  const declared = [...nodes.values()].filter((node) => types(node).includes("TransitionMaterialization") && node.materializationTransition === entry.transitionId && node.materializationModality === entry.modalityId);
  const replaced = declared.find((node) => node["@id"] === entry.replaces);
  if (entry.replaces !== undefined && !replaced) return kept(entry, `${entry.replaces} is not declared here through ${entry.modalityId}`);
  if (entry.status === "at-target") {
    removeMaterialization(result, nodes, replaced!);
    return { transitionId: entry.transitionId, modalityId: entry.modalityId, outcome: "removed", materializationId: replaced!["@id"] };
  }
  if (!replaced && declared.length) return kept(entry, `already declares ${declared.map((node) => node["@id"]).join(", ")}`);
  return writePath(result, keys, nodes, entry, replaced);
}

/** Writes the found steps as a new materialization, or in place of the one they replace, keeping its id and label. */
function writePath(result: Json & { nodes: Json[] }, keys: Keys, nodes: ReadonlyMap<string, UjgNode>, entry: DiscoveredMaterialization, replaced: UjgNode | undefined): MaterializationWrite {
  const suffix = suffixes[entry.modalityId] ?? slug(entry.modalityId.replace(/^.*[:/#]/, ""));
  const id = replaced?.["@id"] ?? `urn:materialization:${transitionName(entry.transitionId)}:${suffix}`;
  const stepBase = id.startsWith("urn:materialization:") ? `urn:step:${id.slice("urn:materialization:".length)}` : `${id}:step`;
  const steps = entry.steps!;
  const stepIds = steps.map((_step, index) => `${stepBase}:${index + 1}`);
  const reusable = new Set(replaced ? [id, ...stepsOf(replaced)] : []);
  const taken = [id, ...stepIds].filter((candidate) => nodes.has(candidate) && !reusable.has(candidate));
  if (taken.length) return kept(entry, `the IRIs ${taken.join(", ")} are already used`);
  if (replaced) removeMaterialization(result, nodes, replaced);
  steps.forEach((step, index) => result.nodes.push(stepNode(keys, step, stepIds[index], index ? stepIds[index - 1] : undefined)));
  result.nodes.push({
    [keys.id]: id, [keys.type]: "TransitionMaterialization", label: typeof replaced?.label === "string" ? replaced.label : labels[suffix] ?? "Discovered path",
    materializationTransition: entry.transitionId, materializationModality: documentIri(entry.modalityId), materializationSteps: stepIds
  });
  return { transitionId: entry.transitionId, modalityId: entry.modalityId, outcome: replaced ? "replaced" : "added", materializationId: id };
}

function stepNode(keys: Keys, step: DiscoveredMaterializationStep, id: string, previous: string | undefined): Json {
  return {
    [keys.id]: id, [keys.type]: step.kind === "move" ? "MoveStep" : "ActivationStep",
    ...(step.kind === "move" ? { stepMoveKind: documentIri(step.moveKindId) } : {}),
    ...(previous ? { previousStep: previous } : {}),
    ...(step.locatorId ? { stepLocator: step.locatorId } : {})
  };
}

const stepsOf = (materialization: UjgNode): string[] => [materialization.materializationSteps ?? []].flat() as string[];

/** Removes a materialization and the steps no other materialization lists, wherever the document declares them. */
function removeMaterialization(document: Json, nodes: ReadonlyMap<string, UjgNode>, materialization: UjgNode): void {
  const shared = new Set([...nodes.values()].filter((node) => node !== materialization && types(node).includes("TransitionMaterialization")).flatMap(stepsOf));
  const removed = new Set([materialization["@id"], ...stepsOf(materialization).filter((step) => !shared.has(step))]);
  const base = baseOf(document);
  const resolve = (value: unknown) => typeof value !== "string" ? value : base && !/^[a-z][a-z0-9+.-]*:/i.test(value) ? new URL(value, base).href : value;
  const prune = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) {
        const item = value[index] as Json | undefined;
        if (item && typeof item === "object" && removed.has(resolve(item.id ?? item["@id"]) as string)) value.splice(index, 1);
        else prune(item);
      }
    } else if (value && typeof value === "object") Object.values(value).forEach(prune);
  };
  prune(document.nodes);
}

function baseOf(document: Json): string | undefined {
  const inline = [document["@context"]].flat().find((item): item is Json => !!item && typeof item === "object" && typeof (item as Json)["@base"] === "string");
  return inline?.["@base"] as string | undefined;
}

/** Steps need the Operability context; it goes before any inline context so that `@base` stays last. */
function includeOperabilityContext(document: Json): void {
  const contexts = [document["@context"]].flat();
  const operability = `${contextRoot}operability.context.jsonld`;
  if (contexts.includes(operability)) return;
  const inline = contexts.findIndex((item) => typeof item !== "string");
  contexts.splice(inline >= 0 ? inline : contexts.length, 0, operability);
  document["@context"] = contexts;
}
