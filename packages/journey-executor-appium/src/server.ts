import { contract, httpUrlString, knownFields, plainObject } from "@openuji/journey-plugin";

/** A ready Appium server. */
export type AppiumServer = Readonly<{ url: string }>;
function parseAppiumServer(value: unknown): AppiumServer {
  const item = plainObject(value, "AppiumServer");
  knownFields(item, ["url"], "AppiumServer");
  return Object.freeze({ url: httpUrlString(item.url, "AppiumServer.url") });
}
export const appiumServerContract = contract<AppiumServer>("@openuji/appium-server/v1", parseAppiumServer);
