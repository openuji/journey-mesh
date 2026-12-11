// The reviewed Browser graph with the web fixture's entry and instance-key observation binding.
import { loadUjgDocumentGraph, parseUjgDocument } from "../../../model-ujg/src/index.js";
import { compileScopedCrossing } from "../../../model-ujg/src/inspection.js";
import { file, layout } from "../../../model-ujg/test/support/concrete-browser.js";
import { readFixture } from "../../../model-ujg/test/support/observable.js";
import { objective, options } from "../../../focus/test/support/concrete-inspection.js";

const document = await readFixture(new URL("../../../model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld", import.meta.url));
const nodes = document.nodes.map(n => n.id === "urn:binding:options" ? { ...n, surfaceInstanceResolver: "urn:resolver:member" } : n);
nodes.push(
  { id: "urn:b:file", type: "EntryBinding", entry: "urn:e:file", bindingValue: "files" },
  { id: "urn:resolver:member", type: "SurfaceInstanceResolver", instanceKeyFeature: "urn:feature:key" },
  { id: "urn:feature:key", type: "AccessibleFeature", accessibleFeatureName: "data-key", accessibleFeatureValue: "*" }
);
const graph = await loadUjgDocumentGraph(parseUjgDocument(JSON.stringify({ ...document, nodes })));

export const crossing = (revision: "L1" | "L2", request = objective("neighbor", file("B"), file("C"))) =>
  compileScopedCrossing(graph, layout(revision), "main", request, { resolver: options.resolver, resolvers: options.resolvers });
