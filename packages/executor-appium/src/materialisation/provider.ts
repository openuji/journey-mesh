// Coordinates live native accessibility recognition, pure policy evaluation, locator resolution, observed focus
// and separate fallback derivation. Never sends input during derive(); conservatively refuses speculative search.
import { keyboardTextEntryInputModalityId, touchInputModalityId } from "@journey-mesh/execution-model";
import {
  MaterialisationError, type DerivedLocator, type DerivedMaterialisation, type DerivedMovement, type DerivedStep,
  type FoundWay, type MaterialisationFailure, type MaterialisationProvider, type MovementModalities, type RequiredMovement, type Unrecognized
} from "@journey-mesh/plugin";
import type { EntryTarget } from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeJourneyClient } from "../appium-platform.js";
import type { NativeAppiumSession } from "../contracts.js";
import type { ConfiguredNativePolicy, NativeIntendedStep } from "./policy.js";
import {
  describeNativeNode, matchNativeLocator, matchNativeObservation, parseNativeScreen, synthesizeNativeLocator,
  type RecognizedNativeNode, type RecognizedNativeScreen
} from "./recognition.js";

export type NativeScreens = Readonly<{
  sessionFor(operation: EntryTarget): Promise<NativeAppiumSession<unknown>>;
  waitReady?(operation: EntryTarget, query: string): Promise<void>;
  isAborted?(): boolean;
}>;

type ProviderPlatform = Pick<
  AppiumPlatform<NativeAppiumSession<unknown>, NativeAppiumExecutorOptions<NativeAppiumSession<unknown>, object, NativeJourneyClient>>,
  "id" | "label" | "vocabulary" | "observationQuery" | "touch"
>;

function fail(kind: MaterialisationFailure["kind"], message: string): never {
  throw new MaterialisationError({ kind, message });
}

function observedPosition(screen: RecognizedNativeScreen): string {
  const focused = screen.nodes.filter((node) => node.focused);
  if (focused.length === 1) return describeNativeNode(focused[0]!);
  return focused.length === 0 ? "none (no focused object observed)" : "ambiguous (multiple focused objects observed)";
}

export class AppiumMaterialisationProvider implements MaterialisationProvider {
  private readonly seen: RecognizedNativeScreen[] = [];

  constructor(
    private readonly platform: ProviderPlatform,
    private readonly configured: ConfiguredNativePolicy,
    private readonly screens: NativeScreens
  ) {}

  /** Only an InputModalityProfile says that text is entered; a Command alone does not. */
  modalitiesFor({ observation, requiredInputModalityProfiles }: RequiredMovement): readonly string[] {
    return observation && requiredInputModalityProfiles.length
      ? [...this.platform.touch.modalities, keyboardTextEntryInputModalityId]
      : [...this.platform.touch.modalities];
  }

  async derive(movement: RequiredMovement, modalities: MovementModalities): Promise<DerivedMovement> {
    const name = movement.transition.label ?? movement.transition.id;
    const supported = [...this.platform.touch.modalities, keyboardTextEntryInputModalityId];
    if (!supported.includes(modalities.canonical)) {
      fail("unsupported-interaction", `${name}: ${this.platform.label} does not support input modality ${modalities.canonical}`);
    }
    if (!movement.observation) fail("unknown-intent", `${name}: ${this.platform.label} cannot derive intent without a Command observation`);
    await this.screens.waitReady?.(movement, this.platform.observationQuery(movement.observation.bindings)).catch((error: unknown) => {
      if (this.screens.isAborted?.() || (error instanceof Error && error.name === "AbortError")) throw error;
    });
    const screen = parseNativeScreen(await (await this.screens.sessionFor(movement)).source(), this.platform.vocabulary, this.platform.id);
    this.seen.push(screen);
    const matched = matchNativeObservation(screen, this.platform.vocabulary, movement.observation.bindings);
    if (matched.length !== 1) {
      fail(matched.length === 0 ? "recognition" : "unresolved-structure",
        matched.length === 0 ? `${name}: target was not recognized on the current native screen` : `${name}: target matched ${matched.length} elements on the current native screen`);
    }
    const target = matched[0]!;
    const intent = this.evaluate(screen, target, modalities.canonical);
    if ("unknown" in intent) fail("unknown-intent", `${name}: ${intent.unknown}`);
    const actualPosition = observedPosition(screen);
    if (modalities.canonical === keyboardTextEntryInputModalityId && !intent.steps.length) return { expectedStart: intent.expectedStart, actualPosition };
    if (!intent.steps.length) fail("unknown-intent", `${name}: policy returned no steps for ${modalities.canonical}`);
    const resolve = this.resolver(screen, movement, target, name);
    const canonical = resolve.materialisation(modalities.canonical, intent.steps, `${name}, by touch`);
    const fallbacks = modalities.fallbacks.flatMap((modalityId) => {
      if (!this.platform.touch.modalities.includes(modalityId)) return [];
      const fb = this.evaluate(screen, target, modalityId);
      if ("unknown" in fb || !fb.steps.length || fb.steps.some((step) => step.kind === "move" && !this.supportsMove(modalityId, step.moveKindId))) return [];
      const first = fb.steps[0]!;
      const start = first.kind === "activation" && first.on ? resolve.tryLocator(first.on, true) : undefined;
      return [{ ...resolve.materialisation(modalityId, fb.steps, `${name}, by ${modalityId}`), ...(start ? { start } : {}) }];
    });
    return { ways: { canonical, fallbacks }, expectedStart: intent.expectedStart, actualPosition };
  }

  async search(_movement: RequiredMovement, modalityId: string): Promise<FoundWay> {
    return { none: `${this.platform.label} does not explore alternative native paths through ${modalityId}` };
  }

  /** A native screen is not asked for the members of a collection: a path that needs them cannot be prepared on it. */
  async recognize(): Promise<Unrecognized> {
    return { unrecognized: `${this.platform.label} recognizes no members of a collection, so a path that needs them cannot be prepared` };
  }

  /** Nothing a native screen shows declares the entry that a selector selects: a path that needs one cannot be prepared on it. */
  async recognizeSelection(): Promise<Unrecognized> {
    return { unrecognized: `${this.platform.label} recognizes no value that selects an entry, so a path that needs one cannot be prepared` };
  }

  unusedOptions(): readonly string[] {
    return this.configured.policy.unusedOptions?.(this.configured.options, this.seen) ?? [];
  }

  private evaluate(screen: RecognizedNativeScreen, target: RecognizedNativeNode, modality: string) {
    return this.configured.policy.canonical({
      platform: this.platform.id, modality, target, screen, supportedMoveKinds: this.platform.touch.moveKinds
    }, this.configured.options);
  }

  private supportsMove = (modalityId: string, moveKindId: string) =>
    modalityId === touchInputModalityId && this.platform.touch.moveKinds.includes(moveKindId);

  private resolver(screen: RecognizedNativeScreen, movement: RequiredMovement, target: RecognizedNativeNode, name: string) {
    const bindings = movement.observation?.bindings ?? [];
    const declared = bindings.length === 1 && bindings[0]!.locators.length === 1 ? bindings[0]!.locators[0]! : undefined;
    const tryLocator = (node: RecognizedNativeNode, requireVisible: boolean): DerivedLocator | undefined => {
      if (declared && node.key === target.key) {
        const matches = matchNativeLocator(screen, this.platform.vocabulary, declared, { requireVisible });
        if (matches.length === 1 && matches[0]!.key === node.key) return { declared: declared.id };
      }
      return synthesizeNativeLocator(screen, this.platform.vocabulary, node, { requireVisible });
    };
    const locator = (node: RecognizedNativeNode, requireVisible: boolean): DerivedLocator =>
      tryLocator(node, requireVisible) ?? fail("recognition", `${name}: recognized ${describeNativeNode(node)}, but no unique native locator can address it`);
    const materialisation = (modalityId: string, steps: readonly NativeIntendedStep[], label: string): DerivedMaterialisation => ({
      label, modalityId,
      steps: steps.map((step): DerivedStep => {
        if (step.kind === "move") {
          if (!this.supportsMove(modalityId, step.moveKindId)) fail("unsupported-interaction", `${name}: ${this.platform.label} cannot perform ${step.moveKindId} through ${modalityId}`);
          return { kind: "move", moveKindId: step.moveKindId, ...(step.to ? { locator: locator(step.to, false) } : {}) };
        }
        return { kind: "activation", ...(step.on ? { locator: locator(step.on, true) } : {}) };
      })
    });
    return { tryLocator, materialisation };
  }
}
