import type { AppiumSessionFactory } from "./contracts.js";

/** WebdriverIO and raw protocol commands remain inside this imperative port. */
export const createWebdriverIoSession: AppiumSessionFactory = async (options) => {
  const { remote } = await import("webdriverio");
  options.signal?.throwIfAborted();
  const client = await remote({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 4723,
    path: options.path ?? "/",
    protocol: options.protocol ?? "http",
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 1_200_000,
    capabilities: { platformName: "Android", "appium:automationName": "UiAutomator2", ...options.capabilities }
  });
  return {
    id: client.sessionId,
    async findElements(xpath) {
      const found = await client.findElements("xpath", xpath);
      return Object.freeze(found.map((item) => Object.freeze({ elementId: item["element-6066-11e4-a52e-4f735466cecf"] })));
    },
    async tap(id) { await client.elementClick(id); },
    async setValue(id, value) {
      options.signal?.throwIfAborted();
      await client.elementClear(id);
      options.signal?.throwIfAborted();
      await client.elementSendKeys(id, value);
    },
    source: () => client.getPageSource(),
    screenshot: () => client.takeScreenshot(),
    async deviceMetrics() {
      const densityDpi = await client.getDisplayDensity();
      const platformVersion = (client.capabilities as Record<string, unknown>).platformVersion;
      return Object.freeze({
        ...(Number.isFinite(densityDpi) && densityDpi > 0 ? { densityDpi } : {}),
        ...(typeof platformVersion === "string" ? { platformVersion } : {})
      });
    },
    async activateApplication(applicationId) { await client.execute("mobile: activateApp", { appId: applicationId }); },
    async terminateApplication(applicationId, timeoutMs) {
      await client.execute("mobile: terminateApp", { appId: applicationId, ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) });
    },
    async clearApplication(applicationId) { await client.execute("mobile: clearApp", { appId: applicationId }); },
    async openDeepLink(url, applicationId) { await client.execute("mobile: deepLink", { url, package: applicationId }); },
    async close() { await client.deleteSession(); }
  };
};
