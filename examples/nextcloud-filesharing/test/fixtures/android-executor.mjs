import { appiumExecutor, appiumMaterialisingExecutor, touchNavigationPolicy } from "@journey-mesh/executor-appium";
import { appiumAndroidObservationContract } from "@journey-mesh/executor-appium/observation";

// Two one-pixel PNGs give successive captures different device output.
const screenshots = ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC"];

function androidFixtureXml(udid, capture) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <android.widget.FrameLayout class="android.widget.FrameLayout" displayed="true">
    <android.widget.TextView class="android.widget.TextView" text="${udid}-${capture}" displayed="true"/>
    <android.widget.Button class="android.widget.Button" resource-id="com.nextcloud.client:id/login" displayed="true" clickable="true"/>
    <android.widget.EditText class="android.widget.EditText" resource-id="com.nextcloud.client:id/host_url_input" displayed="true" clickable="true"/>
    <android.widget.ImageButton class="android.widget.ImageButton" resource-id="com.nextcloud.client:id/text_input_end_icon" displayed="true" clickable="true"/>
    <android.widget.Button class="android.widget.Button" resource-id="com.android.chrome:id/signin_fre_dismiss_button" displayed="true" clickable="true"/>
    <android.widget.EditText class="android.widget.EditText" hint="Account name or email" displayed="true" clickable="true"/>
    <android.widget.EditText class="android.widget.EditText" hint="Password" displayed="true" clickable="true"/>
    <android.widget.Button class="android.widget.Button" text="Log in" displayed="true" clickable="true"/>
    <android.widget.Button class="android.widget.Button" text="Grant access" displayed="true" clickable="true"/>
    <android.widget.TextView class="android.widget.TextView" text="Account connected" displayed="true"/>
    <android.widget.ImageButton class="android.widget.ImageButton" resource-id="com.android.chrome:id/close_button" displayed="true" clickable="true"/>
    <android.widget.ImageButton class="android.widget.ImageButton" resource-id="com.nextcloud.client:id/menu_button" displayed="true" clickable="true"/>
  </android.widget.FrameLayout>
</hierarchy>`;
}

function executorOptions(udid, context, observers) {
  let capture = 0;
  return {
    application: { apk: "fixture.apk", package: "fixture", activity: ".Main" },
    devices: Object.fromEntries([...context.operations, ...(context.requirements ?? [])].map((op) => [op.touchpointId, { udid }])),
    client: { resolveEntry: () => ({ kind: "application" }), resolveTransitionValue: () => "fixture" },
    executionObservers: observers,
    sessionFactory: async () => ({
      id: udid, activateApplication() {}, tap() {}, swipeDown() {}, setValue() {}, close() {},
      async findElements() { return [{ elementId: "target" }]; },
      async source() { return androidFixtureXml(udid, ++capture); },
      async screenshot() { return screenshots[capture % screenshots.length]; },
      async deviceMetrics() { return { densityDpi: 420 }; }
    })
  };
}

export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: appiumAndroidObservationContract,
  parse: (options) => options,
  create({ udid }, context, { observers }) {
    return appiumExecutor(executorOptions(udid, context, observers));
  },
  materialisation: {
    inputs: ({ udid }) => ({
      policy: { name: touchNavigationPolicy.name, version: touchNavigationPolicy.version, options: touchNavigationPolicy.parse({}) },
      platform: { udid }
    }),
    create({ udid }, context) {
      return appiumMaterialisingExecutor(executorOptions(udid, context, []), {
        policy: touchNavigationPolicy,
        options: touchNavigationPolicy.parse({})
      });
    }
  }
};
