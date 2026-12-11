import { loadUjgDocumentGraph } from "../../src/imports.js";
import { buildUjgModel } from "../../src/model/build.js";
import type { Address, Layout } from "../../src/semantics/concrete.js";

export const graph = await loadUjgDocumentGraph(new URL("../fixtures/ed/semantics/concrete-browser.yamlld", import.meta.url));
export const model = buildUjgModel(graph);
export const row = (surface: string, key: string) => [`urn:surface:${surface}`, key] as const;
export const file = (key: string, pane = "main"): Address => [pane, ...row("file", key)];
export const edge = (id: string) => `urn:t:${id}`;

export function layout(revision: "L1" | "L2"): Layout {
  const keys = revision === "L1" ? ["A", "B", "C"] : ["C", "B", "A"];
  const shortcuts = revision === "L1" ? ["B", "S", "T"] : ["T", "S", "B"];
  const files = {
    scope: "main", collection: "urn:g:files", surface: "urn:surface:file", keys, entry: "B",
    relations: keys.flatMap((from, i) => [
      { edge: edge("neighbor"), direction: "forward" as const, from, to: keys.slice(i + 1, i + 2) },
      { edge: edge("neighbor"), direction: "backward" as const, from, to: i ? [keys[i - 1]] : [] },
      { edge: edge("continue"), from, to: keys.slice(i + 1, i + 2) }
    ])
  };
  return {
    revision, groups: [files, { ...files, scope: "other" }, {
      scope: "main", collection: "urn:g:shortcuts", surface: "urn:surface:shortcut", keys: shortcuts, entry: "B",
      relations: [{ edge: edge("jump"), from: "B", to: ["S", "T"] }]
    }],
    regions: [
      ...["main", "other"].flatMap(id => [
        { id, recognized: [row("home", "start"), row("landing", "home"), row("tools", "bar"), ...["C", "A", "B"].map(k => row("file", k)), ...shortcuts.map(k => row("shortcut", k))] },
        ...keys.flatMap(k => {
          const actions = `${id}/actions/${k}`;
          return [
            { id: actions, owner: file(k, id), recognized: [row("options", "menu"), row("alternate", "details")] },
            { id: actions + "/dialog", owner: [actions, ...row("options", "menu")] as Address, recognized: [row("form", "form")] }
          ];
        })
      ]),
      { id: "shortcut-dialog", owner: ["main", ...row("shortcut", "B")], recognized: [row("form", "form")] }
    ]
  };
}
