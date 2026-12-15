// Pure native interaction policy contract: decides intended physical steps from recognized structure and configuration
// alone — never from WebdriverIO sessions, physical execution, or observed success.
import type { DerivedWays, MovementModalities, RequiredMovement } from "@journey-mesh/plugin";
import type { NativeQueryVocabulary } from "../query-compiler.js";
import type { NativePlatformId, RecognizedNativeScreen } from "./recognition.js";

export type NativePolicyInput = Readonly<{
  platform: NativePlatformId;
  vocabulary: NativeQueryVocabulary;
  screen: RecognizedNativeScreen;
  movement: RequiredMovement;
  modalities: MovementModalities;
  supportedModalities: readonly string[];
  supportedMoveKinds: readonly string[];
}>;

export type NativePolicyOutcome =
  | Readonly<{ kind: "ways"; ways: DerivedWays; expectedStart: string; actualPosition: string }>
  | Readonly<{ kind: "no-steps"; expectedStart: string; actualPosition: string }>;

export type NativeInteractionPolicy<O = unknown> = Readonly<{
  name: string;
  version: string;
  parseOptions(raw: unknown): O;
  derive(input: NativePolicyInput, options: O, used: Set<string>): NativePolicyOutcome;
  unusedOptions?(options: O, used: ReadonlySet<string>): readonly string[];
}>;

export type ConfiguredNativePolicy<O = unknown> = Readonly<{
  policy: NativeInteractionPolicy<O>;
  options: O;
}>;
