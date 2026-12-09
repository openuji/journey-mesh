import { composeStackContract, type ComposeStack } from "@journey-mesh/service-docker/compose";
import { contract, type SourceIdentity } from "@journey-mesh/plugin";
export type AppBuild = Readonly<{ image: string; id: string; identity: SourceIdentity }>;
export type ServerBuild = Readonly<{ image: string; identity: SourceIdentity }>;
/** The running stack: the generic Compose stack contract, which other Compose-based vendors share. */
export type ManagedStack = ComposeStack;
export const appBuildContract = contract<AppBuild>("@journey-mesh/nextcloud-app-build/v1");
export const serverBuildContract = contract<ServerBuild>("@journey-mesh/nextcloud-server-build/v1");
export const managedStackContract = composeStackContract;
