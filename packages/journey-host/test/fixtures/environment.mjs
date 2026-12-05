import { appendFile } from "node:fs/promises";

export const journeyMeshPlugin = {
  kind: "environment", optionalInputs: { fixture: { id: "fixture/token" } }, parse: (options) => options,
  create(options, context, { inputs }) {
    if (options.requireBinding && inputs.fixture !== "bound") throw new Error("Missing environment fixture binding");
    const log = (event) => appendFile(context.resolvePath(options.log), JSON.stringify({ event }) + "\n");
    return {
      async setup(execution) {
        await log("setup");
        if (options.uncooperativeSetupMs) {
          await new Promise((done) => setTimeout(done, options.uncooperativeSetupMs));
          await log("setup done");
        }
        if (options.setupDelay) await new Promise((done, reject) => {
          const timer = setTimeout(done, options.setupDelay);
          const abort = () => { clearTimeout(timer); reject(execution.signal.reason); };
          execution.signal.addEventListener("abort", abort, { once: true });
          if (execution.signal.aborted) abort();
        });
      },
      async teardown({ context }) { context.signal?.throwIfAborted(); await log("teardown"); if (options.hangTeardown) await new Promise(() => {}); if (options.failTeardown) throw new Error("Fixture teardown failure"); }
    };
  }
};
