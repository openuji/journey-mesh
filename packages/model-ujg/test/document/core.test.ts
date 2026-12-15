// Core: the term tables decide, for every domain, which node may declare a property and what it may reference.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, load, startToDone } from "../support/documents.js";

test("a property belongs to the classes of its domain and references nodes of its range", async () => {
  await load(documentOf(["graph"], ...startToDone()));
  await invalid(documentOf(["graph", "surface"], ...startToDone({ graphNode: "urn:start" })), /^invalid-document: urn:go\.graphNode is on the wrong node type$/);
  await invalid(documentOf(["graph"], ...startToDone({ to: "urn:journey" })), /urn:journey must reference CompositeState or JourneyExit or State/);
  await invalid(documentOf(["graph"], ...startToDone({ to: "urn:absent" })), /Missing UJG node urn:absent/);
  await invalid(documentOf(["graph"], ...startToDone({ to: ["urn:start", "urn:done"] })), /urn:go\.to must be one IRI reference/);
});

test("a label is one string on any node", async () => {
  await invalid(documentOf(["graph"], ...startToDone({ label: ["Go", "Los"] })), /urn:go\.label must be one string/);
});

test("standard individuals cannot be redefined or extended under their reserved names", async () => {
  await invalid(documentOf(["observability"], { id: "ujgobservability:keyboard", type: "ObservationEvent" }), /observability#keyboard cannot redefine a standard individual/);
  await invalid(documentOf(["observability"], { id: "ujgobservability:gesture", type: "InputModality" }), /Unknown reserved standard individual https:\/\/ujg\.specs\.openuji\.org\/ed\/ns\/observability#gesture/);
  await invalid(documentOf(["observability"], { id: "https://ujg.specs.openuji.org/ed/ns/observability#gesture", type: "InputModality" }), /Unknown reserved standard individual https:\/\/ujg\.specs\.openuji\.org\/ed\/ns\/observability#gesture/);
  await invalid(documentOf(["observability"], { id: "observability:keyboard", type: "InputModality" }), /observability:keyboard collides with an internal standard identifier/);
  await invalid(documentOf(["operability"], { id: "operability:nextItem", type: "FocusMoveKind" }), /operability:nextItem collides with an internal standard identifier/);
});
