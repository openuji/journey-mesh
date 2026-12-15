// Default native touch-navigation policy: derives direct touch activations for Command-backed targets, no-step text
// entry for recognized text fields, and configured gesture overrides (such as iOS pull-to-refresh on a scrollable list
// whose Command observes a tab) without mutating authored ObservationBindings or inferring intent from observed success.
import { keyboardTextEntryInputModalityId, touchInputModalityId } from "@journey-mesh/execution-model";
import {
  booleanOption, knownOptions, MaterialisationError, optionalString, optionsObject, requiredString,
  type DerivedLocator, type DerivedMaterialisation, type DerivedStep, type RequiredMovement
} from "@journey-mesh/plugin";
import type { NativeInteractionPolicy, NativePolicyInput, NativePolicyOutcome } from "../policy.js";
import {
  describeNativeNode, matchNativeObservation, matchNativeTarget, synthesizeNativeLocator,
  type NativeTargetSpec, type RecognizedNativeNode
} from "../recognition.js";

export type TouchGestureOverride = Readonly<{
  moveKind: string;
  target: NativeTargetSpec;
  thenActivate?: boolean;
}>;

export type TouchNavigationOptions = Readonly<{
  gestures: Readonly<Record<string, TouchGestureOverride>>;
}>;

function fail(kind: MaterialisationError["failure"]["kind"], message: string): never {
  throw new MaterialisationError({ kind, message });
}

function parseFeatures(raw: unknown, label: string): Readonly<Record<string, string>> {
  const object = optionsObject(raw, label);
  return Object.freeze(Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key, requiredString(value, `${label}.${key}`)])
  ));
}

function parseTarget(raw: unknown, label: string): NativeTargetSpec {
  const object = optionsObject(raw, label);
  knownOptions(object, ["role", "accessibleName", "features"]);
  const role = optionalString(object.role, `${label}.role`);
  const accessibleName = optionalString(object.accessibleName, `${label}.accessibleName`);
  const features = object.features === undefined ? undefined : parseFeatures(object.features, `${label}.features`);
  if (role === undefined && accessibleName === undefined && (!features || !Object.keys(features).length)) {
    throw new Error(`${label} must declare role, accessibleName, or features`);
  }
  return Object.freeze({
    ...(role !== undefined ? { role } : {}),
    ...(accessibleName !== undefined ? { accessibleName } : {}),
    ...(features !== undefined ? { features } : {})
  });
}

function parseTouchNavigationOptions(raw: unknown): TouchNavigationOptions {
  const object = optionsObject(raw ?? {}, "materialisation.options");
  knownOptions(object, ["gestures"]);
  const rawGestures = object.gestures === undefined ? {} : optionsObject(object.gestures, "materialisation.options.gestures");
  const gestures: Record<string, TouchGestureOverride> = {};
  for (const [transitionId, value] of Object.entries(rawGestures)) {
    const label = `materialisation.options.gestures.${transitionId}`;
    const entry = optionsObject(value, label);
    knownOptions(entry, ["moveKind", "target", "thenActivate"]);
    gestures[transitionId] = Object.freeze({
      moveKind: requiredString(entry.moveKind, `${label}.moveKind`),
      target: parseTarget(entry.target, `${label}.target`),
      ...(entry.thenActivate !== undefined ? { thenActivate: booleanOption(entry.thenActivate, false) } : {})
    });
  }
  return Object.freeze({ gestures: Object.freeze(gestures) });
}

function declaredLocatorOf({ operation }: RequiredMovement): DerivedLocator | undefined {
  const bindings = operation.observation?.bindings ?? [];
  return bindings.length === 1 && bindings[0]!.locators.length === 1
    ? { declared: bindings[0]!.locators[0]!.id }
    : undefined;
}

function requireUnique(nodes: readonly RecognizedNativeNode[], label: string): RecognizedNativeNode {
  if (nodes.length === 0) fail("recognition", `${label}: target was not recognized on the current native screen`);
  if (nodes.length > 1) fail("unresolved-structure", `${label}: target matched ${nodes.length} elements on the current native screen`);
  return nodes[0]!;
}

function locatorForObserved(input: NativePolicyInput, node: RecognizedNativeNode, label: string): DerivedLocator {
  const declared = declaredLocatorOf(input.movement);
  if (declared) return declared;
  const synthesized = synthesizeNativeLocator(input.screen, input.vocabulary, node);
  if (!synthesized) fail("recognition", `${label}: recognized ${describeNativeNode(node)}, but no unique native locator can address it`);
  return synthesized;
}

function locatorForGestureTarget(input: NativePolicyInput, target: NativeTargetSpec, node: RecognizedNativeNode, label: string): DerivedLocator {
  if (target.role) {
    return { role: target.role, ...(target.accessibleName !== undefined ? { accessibleName: target.accessibleName } : {}), features: target.features ?? {} };
  }
  const synthesized = synthesizeNativeLocator(input.screen, input.vocabulary, node, { requireVisible: false });
  if (!synthesized) fail("recognition", `${label}: recognized ${describeNativeNode(node)}, but no unique native locator can address it`);
  return synthesized;
}

function deriveGesture(input: NativePolicyInput, gesture: TouchGestureOverride, name: string): NativePolicyOutcome {
  const { canonical, fallbacks } = input.modalities;
  if (canonical !== touchInputModalityId || !input.supportedMoveKinds.includes(gesture.moveKind)) {
    fail("unsupported-interaction", `${name}: ${input.platform} cannot perform ${gesture.moveKind} through ${canonical}`);
  }
  const node = requireUnique(matchNativeTarget(input.screen, input.vocabulary, gesture.target, { requireVisible: false }), name);
  const locator = locatorForGestureTarget(input, gesture.target, node, name);
  const steps: DerivedStep[] = [
    { kind: "move", moveKindId: gesture.moveKind, locator },
    ...(gesture.thenActivate ? [{ kind: "activation" as const, locator }] : [])
  ];
  const derivedFallbacks = deriveTouchFallbacks(input, fallbacks, name);
  const where = describeNativeNode(node);
  return {
    kind: "ways",
    ways: { canonical: { label: `${name}, by touch`, modalityId: canonical, steps }, fallbacks: derivedFallbacks },
    expectedStart: where,
    actualPosition: where
  };
}

function deriveTouchFallbacks(input: NativePolicyInput, fallbackModalities: readonly string[], name: string): readonly DerivedMaterialisation[] {
  const result: DerivedMaterialisation[] = [];
  if (!input.movement.operation.observation) return result;
  const observed = matchNativeObservation(input.screen, input.vocabulary, input.movement.operation.observation.bindings);
  if (observed.length !== 1) return result;
  const locator = locatorForObserved(input, observed[0]!, name);
  for (const modalityId of fallbackModalities) {
    if (!input.supportedModalities.includes(modalityId) || modalityId === keyboardTextEntryInputModalityId) continue;
    // Start locator lets runner continuation verify the target object before performing a fallback tap.
    result.push({ label: `${name}, by ${modalityId}`, modalityId, start: locator, steps: [{ kind: "activation", locator }] });
  }
  return result;
}

function deriveActivation(input: NativePolicyInput, name: string): NativePolicyOutcome {
  const { observation } = input.movement.operation;
  if (!observation) {
    fail("unknown-intent", `${name}: touch-navigation cannot derive intent without a Command observation or configured gesture`);
  }
  const node = requireUnique(matchNativeObservation(input.screen, input.vocabulary, observation.bindings), name);
  const locator = locatorForObserved(input, node, name);
  const where = describeNativeNode(node);
  return {
    kind: "ways",
    ways: {
      canonical: { label: `${name}, by touch`, modalityId: input.modalities.canonical, steps: [{ kind: "activation", locator }] },
      fallbacks: deriveTouchFallbacks(input, input.modalities.fallbacks, name)
    },
    expectedStart: where,
    actualPosition: where
  };
}

export const touchNavigationPolicy: NativeInteractionPolicy<TouchNavigationOptions> = Object.freeze({
  name: "touch-navigation",
  version: "1",
  parseOptions: parseTouchNavigationOptions,
  derive(input, options, used) {
    const { transition } = input.movement.operation;
    const name = transition.label ?? transition.id;
    const { canonical } = input.modalities;
    if (!input.supportedModalities.includes(canonical)) {
      fail("unsupported-interaction", `${name}: ${input.platform} does not support input modality ${canonical}`);
    }
    if (canonical === keyboardTextEntryInputModalityId) {
      const { observation } = input.movement.operation;
      if (!observation) fail("unknown-intent", `${name}: text entry requires an observed target field`);
      const node = requireUnique(matchNativeObservation(input.screen, input.vocabulary, observation.bindings), name);
      const where = describeNativeNode(node);
      return { kind: "no-steps", expectedStart: where, actualPosition: where };
    }
    const gesture = options.gestures[transition.id];
    if (gesture) {
      used.add(transition.id);
      return deriveGesture(input, gesture, name);
    }
    return deriveActivation(input, name);
  },
  unusedOptions(options, used) {
    return Object.keys(options.gestures)
      .filter((id) => !used.has(id))
      .map((id) => `touch-navigation gesture override for ${id} matched no movement`);
  }
});

export const defaultAppiumPolicies: Readonly<Record<string, NativeInteractionPolicy>> = Object.freeze({
  [touchNavigationPolicy.name]: touchNavigationPolicy
});
