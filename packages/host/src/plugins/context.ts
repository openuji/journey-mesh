import { immutableSnapshot } from "@journey-mesh/core";
import { dirname, resolve } from "node:path";
import { type JourneyConfigContext, type JourneyArtifactStore, type JourneyPluginContext, type JourneyRunMode, type ObservationPublisher } from "@journey-mesh/plugin";
import type { JourneyPlanOperation } from "@journey-mesh/runner";
import type { Environment } from "../config/load.js";
import { aliasedOperation, type Segment } from "../compile.js";

export type ContextInput = Readonly<{
  configPath: string;
  env: Environment;
  testId: string;
  artifacts: JourneyArtifactStore;
  /** The operations the component sees; references resolve only among them. */
  operations?: readonly JourneyPlanOperation[];
  /** The test's journey items; a reference `<journey item>.<alias>` names an operation through its item's aliases. */
  segments?: ReadonlyMap<string, Segment>;
  /** Component-scoped identity for resource ownership. */
  componentId?: string;
  /** Omitted where no runtime observer runs, e.g. a manual walkthrough. */
  observations?: ObservationPublisher;
  /** `materialise` during preparation, `manual` during a manual walkthrough, `test` otherwise. */
  mode?: JourneyRunMode;
}>;

/** Nothing subscribes outside a suite run, so producers always publish without checking for a port. */
const unobserved: ObservationPublisher = Object.freeze({ async publish() {} });

/** Every plugin context is built here, with its operation scope fixed at construction. */
export function pluginContext({ configPath, env, testId, artifacts, operations = [], segments = new Map(), componentId = testId, observations = unobserved, mode = "test" }: ContextInput): JourneyPluginContext {
  const scope = immutableSnapshot(operations);
  const byId = new Map<string, JourneyPlanOperation[]>();
  for (const operation of scope) {
    const list = byId.get(operation.id);
    if (list) list.push(operation);
    else byId.set(operation.id, [operation]);
  }
  return Object.freeze({
    configPath, env: immutableSnapshot(env), testId, artifacts, operations: scope, componentId, observations, mode,
    resolvePath: (path: string) => resolve(dirname(configPath), path),
    resolveOperation(reference: string) {
      const id = aliasedOperation(segments, reference) ?? reference;
      const matches = byId.get(id);
      if (!matches || matches.length !== 1) throw new Error(`Unknown or ambiguous compiled operation: ${reference}`);
      return matches[0];
    }
  });
}

/** Drop runtime ports before calling any parser or preflight validator. */
export function configContext(context: JourneyPluginContext): JourneyConfigContext {
  const { artifacts: _artifacts, componentId: _componentId, observations: _observations, ...configuration } = context;
  return Object.freeze(configuration);
}

/** Preparation has no artifact side effects or mutable evidence registry. */
export const preflightArtifacts: JourneyArtifactStore = Object.freeze({
  files: Object.freeze([]),
  async write() { throw new Error("Evidence cannot be written during configuration preparation"); },
  async read() { throw new Error("Evidence cannot be read during configuration preparation"); }
});
