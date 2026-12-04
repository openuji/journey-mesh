import { contract, interfaceContract } from "@openuji/journey-plugin";
import { appendFile } from "node:fs/promises";

export const fixtureObservationContract = contract("fixture", interfaceContract("FixtureObserver", {}));

export const journeyMeshPlugin = {
  kind: "executor", observationContract: fixtureObservationContract,
  parse(options) { if (!options.name || !options.log) throw new Error("Fixture executor needs name and log"); return options; },
  validateOperations(options, context) {
    for (const operation of context.operations) if (options.unsupported === operation.segment) throw new Error("Unsupported fixture target");
  },
  create(options, context, dependencies) {
    const log = (event, item) => appendFile(context.resolvePath(options.log), JSON.stringify({ event, name: options.name, item }) + "\n");
    return {
      name: options.name,
      describeOperation(operation) {
        if (options.unsupported !== undefined && options.unsupported === operation.state?.id) throw new Error("Unsupported fixture operation");
        return { name: options.name };
      },
      createSession({ context: execution }) {
        let closed = false;
        return {
          async start() {
            await log("start", execution.inputMode.id);
            if (options.startDelay) await new Promise((resolve) => setTimeout(resolve, options.startDelay));
            if (execution.signal?.aborted) { await log("late-resource-released"); execution.signal.throwIfAborted(); }
            if (options.failStart) throw new Error("Fixture startup failure");
          },
          openEntry(operation) { return log("entry", operation.segment); },
          async assertState(operation) {
            await log("state", operation.segment);
            if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
            execution.signal?.throwIfAborted();
            if (options.fail === operation.state.id) throw new Error("Fixture state failure");
          },
          performTransition() {}, recordControlFlow() {},
          async close() {
            if (closed) return; closed = true; await log("close");
            if (options.hangClose) await new Promise(() => {});
            if (options.failClose) throw new Error("Fixture close failure");
          }
        };
      }
    };
  }
};
