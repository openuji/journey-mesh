// Default native touch-navigation policy: direct activation on the recognized target, or no steps for text entry.
import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import { noOptions } from "@journey-mesh/plugin";
import type { NativeInteractionPolicy } from "../policy.js";
import { describeNativeNode } from "../recognition.js";

export const touchNavigationPolicy: NativeInteractionPolicy<Readonly<Record<string, never>>> = Object.freeze({
  name: "touch-navigation",
  version: "1",
  parse(raw) {
    noOptions(raw);
    return Object.freeze({});
  },
  canonical({ modality, target }) {
    const expectedStart = describeNativeNode(target);
    if (modality === keyboardTextEntryInputModalityId) return { steps: [], expectedStart };
    return { steps: [{ kind: "activation", on: target }], expectedStart };
  }
});
