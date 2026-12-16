// A suite whose model stops its paths where a page has to be asked for the members of a collection, and whose provider
// answers from its options. Nothing here starts a browser.
import { fileURLToPath } from "node:url";
import { materialisableProject, type Json } from "./materialisable-project.js";

const frontierModel = fileURLToPath(new URL("../fixtures/frontier-model.mjs", import.meta.url));
export const files = "urn:collection:files", menu = "urn:collection:options";
type Members = Readonly<{ members: readonly Json[]; complete: boolean; arrival?: Json }>;

const member = (name: string): Json => ({ locator: { role: "listitem", accessibleName: name, features: { "accessible-name-exact": "true" } }, matches: {} });
/** What a page shows of a collection: its members, and where the user is meant to arrive in it and where focus is. */
export const showing = (names: readonly string[], arrival?: Json, complete = true): Members => ({ members: names.map(member), complete, ...(arrival ? { arrival } : {}) });

/** Where the path of the item `segment` needs members: after `before` of its steps. */
export type Need = Readonly<{ collection: string; before: number; segment?: string; arrival?: boolean; diverges?: boolean }>;
export const needs: readonly Need[] = [{ collection: files, before: 3, segment: "item" }, { collection: menu, before: 5, segment: "item", arrival: true }];
export const page: Readonly<Record<string, Members>> = { [files]: showing(["report", "notes"]), [menu]: showing(["Open", "Share"], { intended: 0, focused: 0 }) };

/** The materialisable suite with a model that needs `needed` of the page, which shows `answers` of it. */
export const recognisingProject = (answers: Readonly<Record<string, unknown>> = page, needed: readonly Need[] = needs, change: (config: Json) => void = () => {}) =>
  materialisableProject((config) => {
    config.model = { use: frontierModel, options: { needs: needed } };
    config.executors.web.options.members = answers;
    change(config);
  });
