import { iosAppContract, iosDevicesContract } from "@openuji/journey-platform-ios";

export const journeyMeshPlugin = {
  kind: "service",
  outputs: { application: iosAppContract, devices: iosDevicesContract },
  parse: (options) => options,
  create(outputs) { return { name: "fixture-ios-inputs", async resolve() { return { outputs }; } }; }
};
