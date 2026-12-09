// Compile-side UJG model-extension entry point (`@journey-mesh/focus/extension`).
// Knows UJG and nothing about Playwright or any execution platform.
import { defineModelExtensionPlugin, noOptions } from "@journey-mesh/plugin";
import { ujgModelExtension, type UjgModelExtension } from "@journey-mesh/model-ujg/extension";
import { focusInvocationsResolver } from "./invocations.js";
import { focusRestoreCheckKind } from "./kind.js";
import { focusRestoreCheckProvider } from "./provider.js";

export { focusInvocationsResolver, focusRestoreCheckKind, focusRestoreCheckProvider };

export const journeyMeshPlugin = defineModelExtensionPlugin<void, UjgModelExtension>({
  kind: "model-extension",
  extensionContract: ujgModelExtension,
  parse: noOptions,
  create: () => Object.freeze({
    resolvers: Object.freeze({
      invocations: focusInvocationsResolver
    }),
    checks: Object.freeze({
      restore: focusRestoreCheckProvider
    })
  })
});
