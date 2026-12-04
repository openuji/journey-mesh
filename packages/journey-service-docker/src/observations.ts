import { arrayOf, contract, knownFields, nonemptyString, oneOf, plainObject, recordOf } from "@openuji/journey-plugin";

/** Runtime connection metadata, never provenance. Contains no Docker client or application logic. */
export type ComposeResource = Readonly<{
  id: string;
  project: string;
  composeFiles: readonly string[];
  envFile: string;
  directory: string;
  environment: Readonly<Record<string, string>>;
  services: readonly string[];
}>;
export type ComposeLifecycleObservation = Readonly<{ phase: "allocated" | "before-release"; resource: ComposeResource }>;

const parseString = (value: unknown, label: string): string => {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
};
const parseResourceFiles = arrayOf(nonemptyString, "ComposeResource.composeFiles");
const parseResourceServices = arrayOf(nonemptyString, "ComposeResource.services");
const parseEnvironment = recordOf(parseString, "ComposeResource.environment");
const parseLifecyclePhase = oneOf(["allocated", "before-release"] as const, "ComposeLifecycleObservation.phase");

function parseComposeResource(value: unknown): ComposeResource {
  const item = plainObject(value, "ComposeResource");
  knownFields(item, ["id", "project", "composeFiles", "envFile", "directory", "environment", "services"], "ComposeResource");
  return Object.freeze({
    id: nonemptyString(item.id, "ComposeResource.id"),
    project: nonemptyString(item.project, "ComposeResource.project"),
    composeFiles: parseResourceFiles(item.composeFiles),
    envFile: nonemptyString(item.envFile, "ComposeResource.envFile"),
    directory: nonemptyString(item.directory, "ComposeResource.directory"),
    environment: parseEnvironment(item.environment),
    services: parseResourceServices(item.services)
  });
}

function parseComposeLifecycle(value: unknown): ComposeLifecycleObservation {
  const item = plainObject(value, "ComposeLifecycleObservation");
  knownFields(item, ["phase", "resource"], "ComposeLifecycleObservation");
  return Object.freeze({
    phase: parseLifecyclePhase(item.phase),
    resource: parseComposeResource(item.resource)
  });
}

export const composeLifecycle = contract<ComposeLifecycleObservation>(
  "@openuji/docker-compose-lifecycle/v1",
  parseComposeLifecycle
);

/** Output of the Compose command that starts a stack (image pulls, container creation), one line per new state. */
export type ComposeProgressObservation = Readonly<{ project: string; line: string }>;
function parseComposeProgress(value: unknown): ComposeProgressObservation {
  const item = plainObject(value, "ComposeProgressObservation");
  knownFields(item, ["project", "line"], "ComposeProgressObservation");
  return Object.freeze({
    project: nonemptyString(item.project, "ComposeProgressObservation.project"),
    line: nonemptyString(item.line, "ComposeProgressObservation.line")
  });
}
export const composeProgress = contract<ComposeProgressObservation>(
  "@openuji/docker-compose-progress/v1",
  parseComposeProgress
);
