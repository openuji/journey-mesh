import type { AppiumConnection, AppiumExecutionObserverOf, AppiumObservationOf, AppiumSessionOptions, NativeAppiumSession } from "./contracts.js";

export type IosDeviceMetrics = Readonly<{ scale?: number; platformVersion?: string }>;

/** iOS XCUITest runtime port. Exposes no Android-only commands such as `clearApplication`. */
export type IosAppiumSession = NativeAppiumSession<IosDeviceMetrics> & {
  /** Drags one finger downward from the center of the target element; requires vertical room below it. */
  swipeDown(elementId: string): Promise<void>;
  terminateApplication(bundleId: string): Promise<void>;
};

export type IosAppiumSessionFactory = (options: AppiumSessionOptions & AppiumConnection) => Promise<IosAppiumSession>;

export type IosAppiumApplicationConfig = Readonly<{
  app: string;
  bundleId: string;
}>;

export type IosAppiumOperationObservation = AppiumObservationOf<IosAppiumSession>;
export type IosAppiumExecutionObserver = AppiumExecutionObserverOf<IosAppiumSession>;
