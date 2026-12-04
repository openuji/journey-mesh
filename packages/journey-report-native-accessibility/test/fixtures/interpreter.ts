import type { NativePlatform } from "@openuji/journey-observer-native-accessibility/evidence";
import { nativeAccessibilityInterpreter } from "../../src/index.js";

/** A native platform for tests, loaded by the reporter as an interpreter module. */
export const testPlatform: NativePlatform<"test"> = Object.freeze({ id: "test", label: "Test", typeName: "Test", executorName: "test-executor" });
export const journeyMeshInterpreter = nativeAccessibilityInterpreter(testPlatform, ["Test heuristics only."]);
