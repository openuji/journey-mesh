// Minimal policy plugin used by the runtime integration suite.
export const journeyMeshPlugin = {
  kind: "policy", parse() {},
  create() { return { id: "fixture-input-mode" }; }
};
