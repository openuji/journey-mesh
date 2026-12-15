import { appendFile } from "node:fs/promises";

const gates = new Map();

/** Deterministic test synchronization gate for controlling service start and release ordering. */
export function createServiceGate(id, { holdStart = true, holdDown = false } = {}) {
  let markEntered;
  let markEnteredDown;
  let markFinishedDown;
  let releaseStart;
  let releaseDown;
  const entered = new Promise((resolve) => { markEntered = resolve; });
  const enteredDown = new Promise((resolve) => { markEnteredDown = resolve; });
  const finishedDown = new Promise((resolve) => { markFinishedDown = resolve; });
  const startWait = holdStart ? new Promise((resolve) => { releaseStart = resolve; }) : Promise.resolve();
  const downWait = holdDown ? new Promise((resolve) => { releaseDown = resolve; }) : Promise.resolve();
  const gate = {
    entered,
    enteredDown,
    finishedDown,
    releaseStart() { releaseStart?.(); },
    releaseDown() { releaseDown?.(); },
    dispose() { gates.delete(id); },
    _waitStart() { markEntered(); return startWait; },
    _waitDown() { markEnteredDown(); return downWait; },
    _finishDown() { markFinishedDown(); }
  };
  gates.set(id, gate);
  return gate;
}

async function stop(options, context) {
  const gate = options.gateId ? gates.get(options.gateId) : undefined;
  await appendFile(context.resolvePath(options.log), JSON.stringify({ event: "down", name: options.name }) + "\n");
  try {
    if (gate) await gate._waitDown();
    if (options.failDown) throw new Error(`Fixture service ${options.name} down failure`);
    if (options.hangDown) await new Promise(() => {});
  } finally {
    gate?._finishDown();
  }
}
export const journeyMeshPlugin = {
  kind: "service",
  parse(options) { if (!options.name || !options.log) throw new Error("Fixture service needs name and log"); return options; },
  structureInputs: () => ({}),
  create(options, context) {
    return { name: options.name, async acquire() {
      const gate = options.gateId ? gates.get(options.gateId) : undefined;
      await appendFile(context.resolvePath(options.log), JSON.stringify({ event: "up", name: options.name }) + "\n");
      try {
        // Ignores cancellation, as a slow start that cannot be interrupted would.
        if (gate) await gate._waitStart();
        if (options.startDelayMs) await new Promise((done) => setTimeout(done, options.startDelayMs));
        if (options.identity) await context.artifacts.write({ name: `${options.name}.identity.json`, data: JSON.stringify(options.identity), contentType: "application/json" });
        if (options.failUp) throw new Error(`Fixture service ${options.name} up failure`);
        return { outputs: {}, provenance: options.identity, release: () => stop(options, context) };
      } catch (error) { await stop(options, context); throw error; }
    } };
  }
};
