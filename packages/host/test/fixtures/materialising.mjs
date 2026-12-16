// Plugins around a materialisation that need no browser. Every component appends what it does to the file `events`.
import { appendFile, readFile } from "node:fs/promises";
import { MaterialisationError } from "@journey-mesh/plugin";

const log = (context, line) => appendFile(context.resolvePath("events"), `${line}\n`);
/** `structure` stands for the settings that decide what users meet; a component without it declares nothing. */
const structureInputs = ({ structure }) => structure;

const executorOf = (settings, context) => ({
  name: "fixture",
  establishesStart: (_operation, { startLocator, modality, steps }) =>
    startLocator !== undefined || (modality.id === "observability:pointer" && steps[0]?.moveKind?.id === "operability:pointAt" && steps[0]?.locator !== undefined),
  createSession: () => {
    let confirmations = 0;
    return {
      start: () => log(context, "session"),
      openEntry() {}, assertState() {}, recordControlFlow() {},
      async confirmState(operation) {
        confirmations++;
        if (settings.failConfirm === true || settings.failConfirm === confirmations) {
          throw new Error(`source ${operation.state.id} disappeared`);
        }
      },
      async performTransition(operation, decision) {
        await log(context, `${operation.transition.label} ${decision.materialization.label}`);
        if (settings.brokenUncertain?.includes(decision.materialization.label)) {
          throw Object.assign(new Error(`${decision.materialization.label} sent input`), { attempt: { kind: "uncertain", reason: "activation was sent" } });
        }
        if (settings.broken?.includes(decision.materialization.label)) {
          throw Object.assign(new Error(`${decision.materialization.label} is broken`), { attempt: { kind: "observed-unchanged" } });
        }
      }
    };
  }
});

const wayThrough = (modalityId, name) => ({
  label: `${name} ${modalityId.split(":").at(-1)}`, modalityId,
  steps: [...(modalityId.endsWith("pointer") ? [{ kind: "move", moveKindId: "operability:pointAt", locator: { role: "button", accessibleName: "Open", features: {} } }] : []), { kind: "activation" }]
});
const providerOf = (settings, context, asked = new Map()) => ({
  modalitiesFor: () => ["observability:keyboard", "observability:pointer"],
  async derive({ transition: { label } }, { canonical, fallbacks }) {
    if (label === settings.unknown) throw new Error(`nothing is known about ${label}`);
    const name = settings.page ? (await readFile(context.resolvePath(settings.page), "utf8")).trim() : "plain";
    return { ways: { canonical: wayThrough(canonical, name), fallbacks: fallbacks.map((id) => wayThrough(id, name)) }, expectedStart: "the start", actualPosition: "the start" };
  },
  async search({ transition: { label } }, modalityId) {
    await log(context, `search ${label} ${modalityId}`);
    if (settings.searchFinds) {
      return { found: { label: `found ${modalityId.split(":").at(-1)}`, modalityId, start: { role: "button", accessibleName: "Open", features: {} }, steps: [{ kind: "activation" }] } };
    }
    return { none: "this fixture searches nothing" };
  },
  unusedOptions: () => settings.policy?.unused ?? [],
  /** What the page shows of a collection: `settings.members` by collection, an array answering the calls in turn, the last one for the rest. */
  async recognize(_target, { collection }) {
    const calls = (asked.get(collection) ?? 0) + 1;
    asked.set(collection, calls);
    await log(context, `recognize ${collection}`);
    const answer = settings.members?.[collection];
    const given = Array.isArray(answer) ? answer[Math.min(calls, answer.length) - 1] : answer;
    if (given?.refused) throw new MaterialisationError({ kind: given.refused.kind, message: given.refused.message });
    return given ?? { unrecognized: `the fixture page shows no ${collection}` };
  }
});

const common = { observationContract: { id: "fixture" }, parse: (options) => options, create: executorOf };
export const executor = {
  ...common, kind: "executor", clientContract: { id: "fixture-client" },
  materialisation: {
    inputs: ({ policy = {}, screen = "small" }) => ({ policy: { name: "fixture", version: "1", options: policy }, platform: { screen } }),
    create: (settings, context) => ({ executor: executorOf(settings, context), provider: providerOf(settings, context) })
  }
};
export const preparedOnly = { ...common, kind: "executor" };
export const client = { kind: "client", clientContract: { id: "fixture-client" }, parse: (options) => options, create: () => ({}), structureInputs };
export const environment = { kind: "environment", parse: (options) => options, create: ({ stuck }, context) => ({ setup: () => log(context, "environment"), teardown: () => stuck ? new Promise(() => {}) : undefined }), structureInputs };
export const service = {
  kind: "service",
  async parse({ content, ...options }, context) {
    if (options.logParse) await log(context, "parse-service");
    return { ...options, content: context.resolvePath(content) };
  },
  async structureInputs({ structure, content }) { return { structure, content: await readFile(content, "utf8") }; },
  create: ({ fail }, context) => ({
    name: "fixture",
    async acquire() {
      await log(context, "service");
      if (fail) throw new Error("no room for it");
      return { outputs: {}, release: () => log(context, "released") };
    }
  })
};
export const silentService = { ...service, structureInputs: undefined };
