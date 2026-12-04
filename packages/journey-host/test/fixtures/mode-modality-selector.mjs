// A modality selector that can only be built in a discovery run, so a test can see the run mode reach selectors.
export const journeyMeshPlugin = {
  kind: "modality-selector", parse() {},
  create(_settings, context) {
    if (context.mode !== "discovery") throw new Error("modality selector built outside a discovery run");
    return { id: "discovery-input-mode" };
  }
};
