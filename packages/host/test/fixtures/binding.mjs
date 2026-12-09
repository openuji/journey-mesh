export const journeyMeshPlugin = {
  kind: "service",
  outputs: { token: { id: "fixture/token" } },
  parse: (options) => options,
  create() {
    return { name: "fixture-binding", async resolve() {
      return { outputs: { token: "bound" }, access: ["Fixture available"], provenance: { build: "fixture" } };
    } };
  }
};
