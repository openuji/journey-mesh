import { contract } from "@journey-mesh/plugin";

/** A ready Appium server. */
export type AppiumServer = Readonly<{ url: string }>;
export const appiumServerContract = contract<AppiumServer>("@journey-mesh/appium-server/v1");
