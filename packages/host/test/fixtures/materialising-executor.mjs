import { journeyMeshPlugin as baseExecutor } from "./executor.mjs";

// Fixture executor that also supports derived materialisation for host tests exercising interactive UJG plans.
export const journeyMeshPlugin = {
  ...baseExecutor,
  materialisation: {
    inputs(options) {
      return { policy: { name: "fixture", version: "1", options: {} }, platform: { name: options.name } };
    },
    create(options, context, dependencies) {
      return {
        executor: baseExecutor.create(options, context, dependencies),
        provider: {
          modalitiesFor: () => ["observability:keyboard", "observability:pointer", "urn:openuji:input:touch-tap", "urn:openuji:input:touch"],
          async derive(movement, modalities) {
            const declared = movement.operation.observation?.bindings?.[0]?.locators?.[0]?.id;
            const locator = declared ? { declared } : { role: "button", accessibleName: movement.operation.transition.id, features: {} };
            return {
              kind: "ways",
              ways: {
                canonical: { label: movement.operation.transition.id, modalityId: modalities.canonical, steps: [{ kind: "activation", locator }] },
                fallbacks: []
              },
              expectedStart: "fixture-start",
              actualPosition: "fixture-start"
            };
          },
          async search() { return { kind: "none", reason: "fixture" }; },
          unusedOptions: () => []
        }
      };
    }
  }
};
