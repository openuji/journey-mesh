import { composeStackContract, type ComposeStack } from "@openuji/journey-service-docker/compose";
import { contract, knownFields, nonemptyString, plainObject, sourceIdentity, type SourceIdentity } from "@openuji/journey-plugin";
export type AppBuild = Readonly<{ image: string; id: string; identity: SourceIdentity }>;
export type ServerBuild = Readonly<{ image: string; identity: SourceIdentity }>;
/** The running stack: the generic Compose stack contract, which other Compose-based vendors share. */
export type ManagedStack = ComposeStack;
function parseAppBuild(value: unknown): AppBuild {
  const item = plainObject(value, "AppBuild");
  knownFields(item, ["image", "id", "identity"], "AppBuild");
  return Object.freeze({
    image: nonemptyString(item.image, "AppBuild.image"),
    id: nonemptyString(item.id, "AppBuild.id"),
    identity: sourceIdentity(item.identity)
  });
}
function parseServerBuild(value: unknown): ServerBuild {
  const item = plainObject(value, "ServerBuild");
  knownFields(item, ["image", "identity"], "ServerBuild");
  return Object.freeze({
    image: nonemptyString(item.image, "ServerBuild.image"),
    identity: sourceIdentity(item.identity)
  });
}
export const appBuildContract = contract<AppBuild>("@openuji/nextcloud-app-build/v1", parseAppBuild);
export const serverBuildContract = contract<ServerBuild>("@openuji/nextcloud-server-build/v1", parseServerBuild);
export const managedStackContract = composeStackContract;
