import { MaterialisationError, type DerivedWays, type MaterialisationFailure, type MaterialisationProvider, type ModelMaterialisation, type MovementModalities } from "@journey-mesh/plugin";
import {
  attemptOf, declaredInputModalityDecision, errorToJourneyRunError,
  type InputModalityDecision, type JourneyInputMode, type JourneyPlanOperation, type JourneySession, type JourneySessionContext, type TransitionPlanOperation
} from "@journey-mesh/runner";
import type { OpenMovement } from "../compile.js";
import type { MaterialisedOperation } from "./record.js";

/** A movement as it was performed in one input mode. `ways` is absent when it needed no steps. */
export type PreparedMovement = OpenMovement & Pick<MaterialisedOperation, "expectedStart" | "actualPosition" | "result"> & Readonly<{ operation: TransitionPlanOperation; ways?: DerivedWays }>;

export type DerivationInput = Readonly<{
  operations: readonly JourneyPlanOperation[];
  movements: ReadonlyMap<string, OpenMovement>;
  model: ModelMaterialisation;
  context: JourneySessionContext;
  providerOf(operation: JourneyPlanOperation): MaterialisationProvider;
}>;

/** Take the whole path in one session, deriving each movement on the page that the movements before it led to. */
export async function derivePath(input: DerivationInput, session: JourneySession): Promise<readonly PreparedMovement[]> {
  const prepared: PreparedMovement[] = [];
  for (const operation of input.operations) {
    await session.during(`operation ${operation.id}`, async () => {
      input.context.signal?.throwIfAborted();
      await session.open(operation);
      const open = input.movements.get(operation.id);
      if (open) prepared.push(await prepareMovement(input, session, open));
      else await session.run(operation).catch((error: unknown) => { throw afterMovement(prepared.at(-1), error); });
    });
  }
  return prepared;
}

async function prepareMovement({ model, context, providerOf }: DerivationInput, session: JourneySession, open: OpenMovement): Promise<PreparedMovement> {
  const { movement } = open;
  const { inputMode } = context;
  const provider = providerOf(movement.operation);
  const modalities = await permittedModalities(inputMode, context, movement.operation, provider.modalitiesFor(movement));
  const { canonical } = modalities;
  const { ways, ...position } = await provider.derive(movement, { canonical, fallbacks: modalities.fallbacks.filter((id) => id !== canonical) });
  /** The operation as a run performs it through these ways, and what its input mode chooses then. */
  const decided = async (operation: TransitionPlanOperation) => ({ operation, decision: await decisionOf(inputMode, context, operation) });
  const completed = async (derived: DerivedWays) => decided(await model.complete({ ...open, ways: derived }));
  const first = ways ? await completed(ways) : await decided(movement.operation);
  const failure = await session.run(first.operation, { ...first.decision, fallbacks: first.decision.fallbacks ?? [] }).then(() => undefined, (error: unknown) => ({ error }));
  if (!failure) return { ...open, ...position, operation: first.operation, ...(ways ? { ways } : {}), result: { kind: "performed" } };
  const { message } = errorToJourneyRunError(failure.error);
  const unreachable = (reason: string) => failed(movement.operation, "unreachable-destination", `the intended way failed (${message}), and no other led on: ${reason}`, failure.error);
  if (!ways) throw unreachable("it takes no steps, so no other way can be declared for it");

  const prepared = await session.continueWith(first.operation, first.decision, failure.error);
  if (prepared.kind === "continued") return { ...open, ...position, operation: first.operation, ways, result: { kind: "failed", message, continuedWith: prepared.materializationId } };
  // Only a way through the same modality has to be looked for, and only while the application is as it was.
  if (attemptOf(prepared.failure).kind === "uncertain" || !modalities.fallbacks.includes(canonical)) throw unreachable(prepared.reason);
  const searched = await provider.search(movement, canonical);
  if ("none" in searched) throw unreachable(`${prepared.reason}; ${searched.none}`);
  const withFound = { ...ways, fallbacks: [...ways.fallbacks, searched.found] };
  const second = await completed(withFound);
  const tried = new Set(first.decision.fallbacks?.map(({ id }) => id));
  const untried = second.decision.fallbacks?.filter(({ id }) => !tried.has(id)) ?? [];
  const continued = await session.continueWith(second.operation, { ...second.decision, fallbacks: untried }, prepared.failure);
  if (continued.kind === "stopped") throw unreachable(`${prepared.reason}; ${continued.reason}`);
  return { ...open, ...position, operation: second.operation, ways: withFound, result: { kind: "failed", message, continuedWith: continued.materializationId } };
}

const decisionOf = async (inputMode: JourneyInputMode, context: JourneySessionContext, operation: TransitionPlanOperation): Promise<InputModalityDecision> =>
  declaredInputModalityDecision(operation, await inputMode.selectInputModality!(operation, context), inputMode.id);

/** What an input mode would choose if there were a way through every modality of the provider. */
async function permittedModalities(
  inputMode: JourneyInputMode, context: JourneySessionContext, operation: TransitionPlanOperation, offered: readonly string[]
): Promise<MovementModalities> {
  const ways = offered.map((id) => ({ id: `through ${id}`, transitionId: operation.transition.id, modality: { id }, steps: [] }));
  const { modality, fallbacks = [] } = await decisionOf(inputMode, context, { ...operation, interaction: { requiredInputModalityProfiles: [], ...operation.interaction, kind: "input", materializations: ways, fallbacks: ways } });
  return { canonical: modality.id, fallbacks: fallbacks.map((item) => item.modality.id) };
}

/** What follows a movement and does not hold is where that movement was to lead. */
const afterMovement = (last: PreparedMovement | undefined, error: unknown): unknown => last
  ? failed(last.operation, "unreachable-destination", `it was performed, but what follows was not observed: ${errorToJourneyRunError(error).message}`, error)
  : error;

const failed = ({ transition }: TransitionPlanOperation, kind: MaterialisationFailure["kind"], message: string, cause: unknown): MaterialisationError =>
  new MaterialisationError({ kind, message: `${transition.label ? `${transition.label} (${transition.id})` : transition.id}: ${message}` }, { cause });
