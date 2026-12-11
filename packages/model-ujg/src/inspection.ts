import { isDeepStrictEqual } from "node:util";
import type { ControlFlowPlanOperation, JourneyPlanOperation, ResolvedEffect } from "@journey-mesh/execution-model";
import { resolveTransitionEffects } from "./lowering/resolvers/effect.js";
import type { UjgModel } from "./model/model.js";
import { snapshot, UjgCompileError, unsupported, type CompileUjgJourneyPlanOptions, type ResolvedUjgDocumentGraph } from "./document.js";
import type { Replay, ReplayedInstruction, ReplayedMove } from "./planner/replay.js";
import { sameAddress, type Layout } from "./semantics/concrete.js";
import type { ConcreteObjective, Witness } from "./semantics/witness.js";

import { compilePath } from "./compile.js";
import { buildUjgModel } from "./model/build.js";
import { createConcreteKernel } from "./semantics/kernel.js";

/** Internal inspection of independently selected objectives over one pinned handwritten realization. */
export function inspectEdCompilation(graph: ResolvedUjgDocumentGraph, layout: Layout, root: string, objectives: readonly ConcreteObjective[], options: CompileUjgJourneyPlanOptions) {
  const model = buildUjgModel(graph), kernel = createConcreteKernel(model, layout, root);
  const results = snapshot(objectives).map(objective => {
    try {
      const { operations, checks, replayed, references: graphEvidence } = compilePath(model, kernel, options, objective);
      const { steps, matches } = inspectProjection(model, replayed, operations, objective);
      const disposition = matches.length ? { status: "compiled" as const, matches } : { status: "blocked" as const, reason: "Proposed path did not reach the requested movement" };
      return { objective, ...disposition, steps, checks, graphEvidence };
    } catch (error) {
      if (!(error instanceof UjgCompileError && error.isUnsupportedFeature)) throw error;
      return { objective, status: "blocked" as const, reason: error.message };
    }
  });
  return snapshot({ inspection: "concrete" as const, results });
}

type Step = (Exclude<JourneyPlanOperation, ControlFlowPlanOperation> | (ControlFlowPlanOperation & { effects: readonly ResolvedEffect[] }))
  & { readonly inspection: Witness };

type Checkpoint = Extract<Witness, { kind: "checkpoint" }>;
type Movement = Extract<Witness, { kind: "movement" }>;

/** Compare the placement read from the applied configuration to the independently observed leaf and lowered Surface. */
function verifyCheckpoint(witness: Checkpoint, item: ReplayedInstruction, operation: JourneyPlanOperation) {
  const [leaf] = witness.lineage, observed = item.observation?.leaf;
  if (!witness.lineage.every(stay => sameAddress(stay.address, item.observation?.stays[stay.stay])))
    throw new Error(`Incorrect checkpoint placement at ${operation.id}`);
  if (observed?.vertexOccurrence !== leaf.stay || observed.occurrence !== leaf.occurrence || observed.entry !== leaf.entry
    || observed.journey !== leaf.journey || observed.continuity !== witness.continuity || item.checkpoint !== witness.index)
    throw new Error(`Incorrect checkpoint identity at ${operation.id}`);
  if (operation.kind !== "state" || operation.state.id !== leaf.vertex || operation.surface.id !== leaf.address[1])
    throw new Error(`Incorrect lowered checkpoint target at ${operation.id}`);
}

function retainedReturn(origin: ReplayedMove["invocationReturn"], returned: Movement["returned"]) {
  if (returned?.retained[0].stay !== origin?.source || returned?.edge !== origin?.edge || returned?.exit !== origin?.exit)
    throw new Error("Incorrect retained invocation-return witness");
  return returned?.retained;
}

/** Replay's independently authorized endpoints and completed invocation constrain the movement projection. */
function destinationOf(move: ReplayedMove, witness: Movement) {
  if (move.authorized?.concreteKey !== witness.key || move.authorized.direction !== witness.direction)
    throw new Error(`Incorrect movement reference for ${move.edge}`);
  const claim = move.concrete;
  if (!claim || witness.edge !== move.edge || witness.arrival !== claim.arrival || witness.revision !== claim.revision
    || witness.source[0].stay !== move.sourceVertex || !sameAddress(witness.source[0].address, claim.from) || !sameAddress(witness.destination?.[0].address, claim.to))
    throw new Error(`Incorrect movement witness for ${move.edge}`);
  return retainedReturn(move.invocationReturn, witness.returned) ?? witness.destination;
}

const requested = (objective: ConcreteObjective, witness: Movement, address: ConcreteObjective["to"]) =>
  objective.edge === witness.edge && sameAddress(witness.source[0].address, objective.from) && sameAddress(address, objective.to)
  && (objective.direction === undefined || objective.direction === witness.direction);

/** A match must reach the requested member in this move's own following checkpoint, directly or as a leaf's owner. */
export function inspectProjection(model: UjgModel, replay: Replay, operations: readonly JourneyPlanOperation[], objective: ConcreteObjective) {
  const checkpoints = new Map<number, Checkpoint[]>();
  if (operations.length !== replay.instructions.length) throw new Error("Incomplete concrete instruction projection");
  const steps: Step[] = operations.map((operation, i) => {
    const item = replay.instructions[i], inspection = item.inspection;
    if (!inspection) throw new Error(`Missing inspection witness at ${operation.id}`);
    if (inspection.kind === "checkpoint") {
      verifyCheckpoint(inspection, item, operation);
      const leaves = checkpoints.get(inspection.index) ?? [];
      leaves.push(inspection);
      checkpoints.set(inspection.index, leaves);
    }
    // Control flow has no performer. Inspection still preserves the Effect of the authored continuation.
    if (operation.kind === "control-flow") {
      const effect = model.transitions.get(operation.transition.id)!.effect;
      return { ...operation, inspection, effects: resolveTransitionEffects(model, effect) };
    }
    return { ...operation, inspection };
  });
  const matches = replay.moves.flatMap(move => {
    const step = steps[move.instructionIndex], witness = step.inspection;
    if (witness?.kind !== "movement" || step.kind === "state" || step.transition.id !== move.edge) throw new Error("Incorrect lowered movement");
    const destination = destinationOf(move, witness);
    if (!destination) return []; // A child exit can lead directly to its required continuation.
    const point = move.atInstruction === undefined ? undefined : steps[move.atInstruction].inspection;
    const leaves = point?.kind === "checkpoint" ? checkpoints.get(point.index) : undefined;
    if (!leaves?.some(leaf => leaf.arrival === witness.arrival && leaf.revision === witness.revision && isDeepStrictEqual(leaf.lineage.slice(-destination.length), destination)))
      unsupported(`Missing destination checkpoint witness for ${move.edge} at ${JSON.stringify(destination[0].address)} (stay ${destination[0].stay})`);
    return requested(objective, witness, destination[0].address) ? [step.id] : [];
  });
  return { steps, matches };
}
