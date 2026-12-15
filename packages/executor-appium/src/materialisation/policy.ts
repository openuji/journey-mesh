// Pure native interaction policy contract: decides intended physical steps and expected start from recognized
// structure alone — never from sessions, locators, fallback exploration, physical input, or mutable tracking.
import type { NativePlatformId, RecognizedNativeNode, RecognizedNativeScreen } from "./recognition.js";

export type NativeIntendedStep =
  | Readonly<{ kind: "move"; moveKindId: string; to?: RecognizedNativeNode }>
  | Readonly<{ kind: "activation"; on?: RecognizedNativeNode }>;

export type NativeUnknown = Readonly<{ unknown: string }>;

export type NativeCanonicalIntent = Readonly<{
  steps: readonly NativeIntendedStep[];
  expectedStart: string;
}>;

export type NativePolicyContext = Readonly<{
  platform: NativePlatformId;
  modality: string;
  target: RecognizedNativeNode;
  screen: RecognizedNativeScreen;
  supportedMoveKinds: readonly string[];
}>;

export type NativeInteractionPolicy<O = unknown> = Readonly<{
  name: string;
  version: string;
  parse(raw: Record<string, unknown>): O;
  canonical(context: NativePolicyContext, options: O): NativeCanonicalIntent | NativeUnknown;
  unusedOptions?(options: O, screens: readonly RecognizedNativeScreen[]): readonly string[];
}>;

export type ConfiguredNativePolicy<O = unknown> = Readonly<{
  policy: NativeInteractionPolicy<O>;
  options: O;
}>;
