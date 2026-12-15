// The ends of a movement are the members it lies at or in, inside the members around them. The same local members inside
// two files are two ends, in the document that is written for them and in the plan that is compiled from it. A scripted
// page answers for each file, so that nothing here knows a browser.
import assert from "node:assert/strict";
import test from "node:test";

import { keyboardInputModalityId, nextStopMoveKindId, type ResolvedAccessibleLocator, type ResolvedEndpoint, type TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { DerivedLocator, DerivedWays, MaterialisedMovement, RequiredMovement } from "@journey-mesh/plugin";
import { parseUjgDocument } from "../src/index.js";
import { scopedLocatorExtension } from "../src/modules/observability.js";
import { acquire, compiler, files, filesMenu, page, requestFor, scenario } from "./support/files-page.js";

const activate: DerivedWays = { canonical: { label: "by keyboard", modalityId: keyboardInputModalityId, steps: [{ kind: "activation" }] }, fallbacks: [] };

/** The resolution of renaming `file`, with what its page showed. */
async function renaming(file: string) {
  const { path, representation } = (await acquire({ ...page, "urn:collection:files": files(undefined, file) }, requestFor(file))).at(-1)!;
  const movements = path.steps.filter((step): step is RequiredMovement => step.kind === "required-movement");
  return { file, representation, movements, items: movements.map((movement): MaterialisedMovement => ({ source: filesMenu, movement, ways: activate })) };
}

const describe = ({ id, role, accessibleName, contexts }: ResolvedAccessibleLocator): string => `${role ?? id}${accessibleName ? ` ${accessibleName}` : ""}${contexts.length ? ` in ${contexts.map(describe).join(" > ")}` : ""}`;
const transitions = (operations: readonly { kind: string }[]) => operations.filter((item): item is TransitionPlanOperation => item.kind === "transition");

test("the same movement between the same local members inside two files is two ends, and each plan performs only the ways of its own file", async () => {
  const { materialisation } = await compiler();
  const [notes, report] = [await renaming("notes"), await renaming("report")];
  const border = (renamed: typeof notes) => renamed.movements.filter(({ transition }) => transition.id === "urn:t:option-border").map(({ sourceLocator, destinationLocator }) => [sourceLocator!.locator.id, destinationLocator!.locator.id]);
  assert.deepEqual(border(notes), border(report), "the local members are the same in both files");
  assert.notDeepEqual(notes.movements.map(({ sourceLocator }) => sourceLocator?.within.map(({ id }) => id)), report.movements.map(({ sourceLocator }) => sourceLocator?.within.map(({ id }) => id)), "and the members around them are not");

  const document = await materialisation!.write("rename", [...notes.items, ...report.items]);
  const nodes = parseUjgDocument(document).nodes ?? [];
  const borders = nodes.filter((node) => node.materializationTransition === "urn:t:option-border" && node["@type"] === "TransitionMaterialization");
  assert.equal(new Set(borders.map((node) => JSON.stringify([node.materializationSourceLocator, node.materializationDestinationLocator]))).size, 4, "Open to Share and Share to Rename, inside each of the two files");
  // A file that the model declares a CustomLocator for is a context that only a CustomLocator of the binding's own can have.
  const scoped = nodes.filter((node) => String(node["@id"]).startsWith("urn:journey-mesh:scope:"));
  assert.deepEqual([...new Set(scoped.map((node) => node["@type"]))], ["CustomLocator"]);
  assert.deepEqual(new Set(scoped.flatMap((node) => ((node.extensions as Record<string, { within: string[] }>)[scopedLocatorExtension]!).within)), new Set(["urn:locator:notes-file", "urn:locator:report-file"]));

  const compiled = async (renamed: typeof notes, text = document) => transitions((await (await compiler()).compile(filesMenu, scenario, { ...requestFor(renamed.file), representation: renamed.representation, materialisation: text })).operations);
  for (const renamed of [notes, report]) {
    const operations = await compiled(renamed);
    assert.deepEqual(operations, await Promise.all(renamed.items.map((item) => materialisation!.complete(item))), `${renamed.file}: the plan performs the ways that completed its own movements`);
    const [checked] = operations.filter(({ transition }) => transition.id === "urn:t:option-border").map(({ interaction }) => interaction.kind === "input" ? interaction.materializations.map(({ sourceLocator, destinationLocator }) => [describe(sourceLocator!), describe(destinationLocator!)]) : []);
    const inside = `urn:locator:${renamed.file}-file`;
    assert.deepEqual(checked, [[`menuitem Open in ${inside}`, `menuitem Share in ${inside}`]], `${renamed.file}: an end is checked inside the file that it lies in`);
  }
  // The ways of one file are not the ways of another: nothing the document holds for it, nothing is performed.
  await assert.rejects(compiled(notes, await materialisation!.write("report", report.items)), /cannot complete without materialisations/);
  await assert.rejects(compiled(report, await materialisation!.write("notes", notes.items)), /cannot complete without materialisations/);
});

test("the members around an end are its contexts where an AccessibleLocator can have them, whether the end is declared by the model or read from the page", async () => {
  const { materialisation } = await compiler();
  const { movements } = await renaming("notes");
  const todo: ResolvedAccessibleLocator = { id: "urn:journey-mesh:member:todo", role: "listitem", accessibleName: "todo", features: [{ id: "exact", name: "accessible-name-exact", value: "true" }], contexts: [] };
  // As the page of a browser shows it, the option that the model declares a locator for is found by that locator.
  const rename: ResolvedAccessibleLocator = { id: "urn:locator:rename", role: "menuitem", features: [], contexts: [] };
  const inTodo = ({ locator }: ResolvedEndpoint) => ({ locator: locator.id.endsWith("Rename") ? rename : locator, within: [todo] });
  const borders = movements.filter(({ transition }) => transition.id === "urn:t:option-border").map(({ sourceLocator, destinationLocator, ...movement }): MaterialisedMovement =>
    ({ source: filesMenu, movement: { ...movement, sourceLocator: inTodo(sourceLocator!), destinationLocator: inTodo(destinationLocator!) }, ways: activate }));
  const nodes = parseUjgDocument(await materialisation!.write("todo", borders)).nodes ?? [];
  const scoped = nodes.filter((node) => String(node["@id"]).startsWith("urn:journey-mesh:scope:"));
  assert.deepEqual([...new Set(scoped.map((node) => node["@type"]))], ["AccessibleLocator"]);
  assert.ok(scoped.every((node) => (node.contextLocators as string[])[0] === todo.id));
  // The locator the model declares keeps all it constrains, and a locator read from the page is declared as it was read.
  const [declared] = scoped.filter((node) => (node["@id"] as string).endsWith("urn%3Alocator%3Arename"));
  assert.deepEqual([declared!.role, declared!.accessibleName, declared!.contextLocators], ["menuitem", "urn:name:rename", [todo.id]]);
  const [read] = scoped.filter((node) => (node["@id"] as string).endsWith("Share"));
  assert.deepEqual([read!.role, nodes.find((node) => node["@id"] === read!.accessibleName)?.["@type"]], ["menuitem", "MessageMeta"]);
  assert.ok(nodes.some((node) => node["@id"] === todo.id), "the member around is declared where the model declares none");
});

test("the controls that a way starts at and acts on are found inside the members around the movement, so another file's are not the ones it acts on", async () => {
  const { materialisation } = await compiler();
  const [notes, report] = [await renaming("notes"), await renaming("report")];
  // The control that opens the menu of a file, which every file has: by the model's locator for it, and as a page showed it.
  const waysIn = ({ file, movements }: typeof notes): MaterialisedMovement[] => movements.map((movement) => {
    const within = movement.sourceLocator ? [...movement.sourceLocator.within, movement.sourceLocator.locator] : [];
    const at = (locator: DerivedLocator): DerivedLocator => ({ ...locator, within });
    const shortcut = { kind: "shortcut", locator: at({ declared: "urn:locator:actions" }), extensions: { "urn:example:shortcut": { keys: file } } } as const;
    return { source: filesMenu, movement, ways: { canonical: {
      label: "by keyboard", modalityId: keyboardInputModalityId, start: at({ role: "listitem", accessibleName: file, features: {} }),
      steps: [{ kind: "move", moveKindId: nextStopMoveKindId, locator: at({ declared: "urn:locator:actions" }) }, { kind: "activation" }, shortcut]
    }, fallbacks: [] } };
  });
  const nodes = parseUjgDocument(await materialisation!.write("rename", [...waysIn(notes), ...waysIn(report)])).nodes ?? [];
  const locatorsOf = (type: string) => [...new Set(nodes.filter((node) => node["@type"] === type).map((node) => String(node.stepLocator)))].filter((iri) => iri.startsWith("urn:journey-mesh:scope:"));
  for (const type of ["MoveStep", "ShortcutStep"]) {
    const iris = locatorsOf(type);
    assert.ok(["notes", "report"].every((file) => iris.some((iri) => iri.includes(encodeURIComponent(`urn:locator:${file}-file`)))), `${type}: a locator of its own for each file that the same control is found in`);
  }
  assert.deepEqual(new Set(nodes.filter((node) => node["@type"] === "ShortcutStep").flatMap((node) => (node.extensions as Record<string, { keys: string }>)["urn:example:shortcut"]!.keys)), new Set(["notes", "report"]), "the keys that a step names are the step's own");
  assert.ok(nodes.filter((node) => node["@type"] === "ActivationStep").every((node) => node.stepLocator === undefined));

  for (const renamed of [notes, report]) {
    const inside = `urn:locator:${renamed.file}-file`;
    const compiled = transitions((await (await compiler()).compile(filesMenu, scenario, { ...requestFor(renamed.file), representation: renamed.representation, materialisation: await materialisation!.write("rename", [...waysIn(notes), ...waysIn(report)]) })).operations);
    const [{ interaction }] = compiled.filter(({ transition }) => transition.id === "urn:t:open-options");
    assert.ok(interaction.kind === "input");
    const [{ startLocator, steps }] = interaction.materializations;
    assert.equal(describe(startLocator!), `listitem ${renamed.file} in ${inside}`);
    assert.deepEqual(steps.map(({ kind, locator, extensions }) => [kind, locator && describe(locator), extensions && Object.values(extensions)]), [
      ["move", `button File actions in ${inside}`, undefined], ["activation", undefined, undefined], ["shortcut", `button File actions in ${inside}`, [{ keys: renamed.file }]]
    ], `${renamed.file}: each control is the one inside its own file`);
  }
});
