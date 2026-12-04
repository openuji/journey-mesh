// A policy that can only be built in a discovery run, so a test can see the run mode reach policies.
export const journeyMeshPlugin = {
  kind: "policy", parse() {},
  create(_settings, context) {
    if (context.mode !== "discovery") throw new Error("policy built outside a discovery run");
    return { id: "discovery-input-mode" };
  }
};
