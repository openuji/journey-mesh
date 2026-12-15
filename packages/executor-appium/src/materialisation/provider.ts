// Coordinates live native accessibility recognition with a pure native interaction policy.
// Never sends physical input during derive(); conservatively refuses speculative native search.
import { keyboardTextEntryInputModalityId } from "@journey-mesh/execution-model";
import type {
  DerivedMovement, FoundWay, MaterialisationProvider, MovementModalities, RequiredMovement
} from "@journey-mesh/plugin";
import type { JourneyPlanOperation } from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeJourneyClient } from "../appium-platform.js";
import type { NativeAppiumSession } from "../contracts.js";
import type { ConfiguredNativePolicy } from "./policy.js";
import { parseNativeScreen } from "./recognition.js";

export type NativeScreens = Readonly<{
  sessionFor(operation: JourneyPlanOperation): Promise<NativeAppiumSession<unknown>>;
  waitReady?(operation: JourneyPlanOperation, query: string): Promise<void>;
}>;

type ProviderPlatform = Pick<
  AppiumPlatform<NativeAppiumSession<unknown>, NativeAppiumExecutorOptions<NativeAppiumSession<unknown>, object, NativeJourneyClient>>,
  "id" | "label" | "vocabulary" | "observationQuery" | "touch"
>;

export class AppiumMaterialisationProvider implements MaterialisationProvider {
  private readonly used = new Set<string>();

  constructor(
    private readonly platform: ProviderPlatform,
    private readonly configured: ConfiguredNativePolicy,
    private readonly screens: NativeScreens
  ) {}

  /** Only an InputModalityProfile says that text is entered; a Command alone does not. */
  modalitiesFor({ operation }: RequiredMovement): readonly string[] {
    return operation.observation && operation.interaction.requiredInputModalityProfiles.length
      ? [...this.platform.touch.modalities, keyboardTextEntryInputModalityId]
      : [...this.platform.touch.modalities];
  }

  async derive(movement: RequiredMovement, modalities: MovementModalities): Promise<DerivedMovement> {
    if (movement.operation.observation && this.screens.waitReady) {
      await this.screens.waitReady(movement.operation, this.platform.observationQuery(movement.operation.observation.bindings)).catch(() => undefined);
    }
    const session = await this.screens.sessionFor(movement.operation);
    const screen = parseNativeScreen(await session.source(), this.platform.vocabulary, this.platform.id);
    const outcome = this.configured.policy.derive({
      platform: this.platform.id,
      vocabulary: this.platform.vocabulary,
      screen,
      movement,
      modalities,
      supportedModalities: [...this.platform.touch.modalities, keyboardTextEntryInputModalityId],
      supportedMoveKinds: this.platform.touch.moveKinds
    }, this.configured.options, this.used);
    return outcome.kind === "no-steps"
      ? { expectedStart: outcome.expectedStart, actualPosition: outcome.actualPosition }
      : { ways: outcome.ways, expectedStart: outcome.expectedStart, actualPosition: outcome.actualPosition };
  }

  async search(_movement: RequiredMovement, modalityId: string): Promise<FoundWay> {
    return { none: `${this.platform.label} does not explore alternative native paths through ${modalityId}` };
  }

  unusedOptions(): readonly string[] {
    return this.configured.policy.unusedOptions?.(this.configured.options, this.used) ?? [];
  }
}
