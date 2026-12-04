// Minimal modality selector plugin used by the runtime integration suite.
export const journeyMeshPlugin = {
  kind: "modality-selector", parse() {},
  create() { return { id: "fixture-input-mode" }; }
};
