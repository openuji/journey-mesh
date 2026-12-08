// Compile-side UJG model-extension entry point (`@openuji/journey-focus/extension`).
// Knows UJG and nothing about Playwright or any execution platform.
import { defineModelExtensionPlugin, noOptions } from "@openuji/journey-plugin";
import { ujgModelExtension, type UjgModelExtension } from "@openuji/journey-model-ujg/extension";
import { focusRestoreCheckKind } from "./kind.js";
import { focusRestoreCheckProvider } from "./provider.js";

export { focusRestoreCheckKind, focusRestoreCheckProvider };

export const journeyMeshPlugin = defineModelExtensionPlugin<void, UjgModelExtension>({
  kind: "model-extension",
  extensionContract: ujgModelExtension,
  parse: noOptions,
  create: () => Object.freeze({
    checks: Object.freeze({
      restore: focusRestoreCheckProvider
    })
  })
});
