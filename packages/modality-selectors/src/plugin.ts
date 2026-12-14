import { booleanOption, defineModalitySelectorPlugin, knownOptions, requiredString, stringArray } from "@journey-mesh/plugin";
import { defaultModalitySelector, keyboardOnlyModalitySelector, modalityPreferenceSelector, type MaterializationSelectionOptions } from "./index.js";

type ModalitySelectorSettings =
  | { kind: "preset"; preset: "default" | "keyboard-only"; selection: Selection }
  | { kind: "custom"; id: string; modalityPreference: string[]; selection: Selection };

type Selection = Required<MaterializationSelectionOptions>;

export const journeyMeshPlugin = defineModalitySelectorPlugin({
  kind: "modality-selector",
  parse(options): ModalitySelectorSettings {
    knownOptions(options, ["preset", "id", "modalityPreference", "materializationPreference", "requireMaterialization", "fallbackModalities"]);
    const selection: Selection = {
      materializationPreference: options.materializationPreference === undefined
        ? []
        : stringArray(options.materializationPreference, "materializationPreference"),
      requireMaterialization: booleanOption(options.requireMaterialization, true),
      fallbackModalities: options.fallbackModalities === undefined ? [] : stringArray(options.fallbackModalities, "fallbackModalities")
    };
    if (options.preset === "default" || options.preset === "keyboard-only") return { kind: "preset", preset: options.preset, selection };
    if (options.preset !== undefined) throw new Error("Unknown modality selector preset");
    const modalityPreference = stringArray(options.modalityPreference, "modalityPreference");
    if (!modalityPreference.length) throw new Error("modalityPreference must be a nonempty array");
    return { kind: "custom", id: requiredString(options.id, "modality selector id"), modalityPreference, selection };
  },
  create(settings, context) {
    // A discovery run finds the steps a model does not declare yet, so it cannot require them.
    const selection: Selection = context.mode === "discovery" ? { ...settings.selection, requireMaterialization: false } : settings.selection;
    if (settings.kind === "custom") {
      return modalityPreferenceSelector({ id: settings.id, modalityPreference: settings.modalityPreference, ...selection });
    }
    return settings.preset === "default" ? defaultModalitySelector(selection) : keyboardOnlyModalitySelector(selection);
  }
});
