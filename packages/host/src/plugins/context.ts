import { immutableSnapshot } from "@journey-mesh/core";
import { dirname, resolve } from "node:path";
import type { JourneyArtifactStore, JourneyConfigContext, JourneyPluginContext, JourneyRunMode, ObservationPublisher } from "@journey-mesh/plugin";
import type { JourneyPlanOperation, JourneyStep, RequiredMovement } from "@journey-mesh/runner";
import type { Environment } from "../config/load.js";
import { aliasedOperation, type Segment } from "../compile.js";

export type ContextInput = Readonly<{
  configPath: string;
  env: Environment;
  testId: string;
  artifacts: JourneyArtifactStore;
  /** The authoritative ordered steps the component sees; `operations` and `requirements` are projected from it. */
  steps?: readonly JourneyStep[];
  /** The test's journey items; a reference `<journey item>.<alias>` names a step through its item's aliases. */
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

/** Every plugin context is built here; `operations` and `requirements` are immutable projections of `steps`. */
export function pluginContext({ configPath, env, testId, artifacts, steps = [], segments = new Map(), componentId = testId, observations = unobserved, mode = "test" }: ContextInput): JourneyPluginContext {
  const scope = immutableSnapshot(steps);
  const operations = Object.freeze(scope.filter((step): step is JourneyPlanOperation => step.kind !== "required-movement"));
  const requirements = Object.freeze(scope.filter((step): step is RequiredMovement => step.kind === "required-movement"));
  const byId = new Map<string, JourneyStep[]>();
  for (const step of scope) {
    const list = byId.get(step.id);
    if (list) list.push(step);
    else byId.set(step.id, [step]);
  }
  return Object.freeze({
    configPath, env: immutableSnapshot(env), testId, artifacts, operations, requirements, componentId, observations, mode,
    resolvePath: (path: string) => resolve(dirname(configPath), path),
    resolveOperation(reference: string) {
      const id = aliasedOperation(segments, reference) ?? reference;
      const matches = byId.get(id);
      if (!matches || matches.length !== 1) throw new Error(`Unknown or ambiguous compiled operation: ${reference}`);
      const match = matches[0]!;
      if (match.kind === "required-movement") {
        throw new Error(`Operation ${reference} is an unresolved interaction requirement, not a compiled operation`);
      }
      return match;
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
