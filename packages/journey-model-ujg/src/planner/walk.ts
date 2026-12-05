// A walk: the checkpoints and movements of one scheduled Step subject, and the explicit instructions they become.
// Every movement is followed by a checkpoint of all current leaves, except a movement whose required exit
// continuation follows at once: there is no stable configuration between them to observe.
import { unsupported } from "../document.js";
import type { Instruction } from "../instruction.js";
import type { Id, UjgModel } from "../model/model.js";
import { journeyOccurrence, type Configuration, type OccurrenceId } from "../semantics/configuration.js";
import { checkpoint, resolveMove, type Checkpoint, type ResolvedMove } from "../semantics/walk.js";
import { walkEvidence, type WalkEvidence } from "./evidence.js";
import type { Schedule, ScheduledMove } from "./schedule.js";

export type WalkStep =
  | Readonly<{ kind: "observe"; checkpoint: Checkpoint }>
  | Readonly<{ kind: "move"; move: ResolvedMove; reason: ScheduledMove["reason"] }>;

export type Walk = Readonly<{ steps: readonly WalkStep[]; configuration: Configuration; evidence: WalkEvidence }>;

/** An instruction with the occurrence and entry context it runs in, and the checkpoint it belongs to. */
export type PlannedInstruction = Readonly<{ instruction: Instruction; occurrence: OccurrenceId; entry: Id; checkpoint?: number }>;

export function buildWalk(model: UjgModel, start: Configuration, scheduled: Schedule): Walk {
  const steps: WalkStep[] = [{ kind: "observe", checkpoint: checkpoint(start, 0) }];
  let observed = start;
  scheduled.moves.forEach((move, index) => {
    steps.push({ kind: "move", move: resolveMove(move.candidate, move.before, move.after), reason: move.reason });
    if (scheduled.moves[index + 1]?.reason === "required") return;
    steps.push({ kind: "observe", checkpoint: checkpoint(move.after, steps.filter((step) => step.kind === "observe").length, observed) });
    observed = move.after;
  });
  const checkpoints = steps.flatMap((step) => step.kind === "observe" ? [step.checkpoint] : []);
  return Object.freeze({ steps: Object.freeze(steps), configuration: scheduled.configuration, evidence: walkEvidence(model, start, scheduled, checkpoints) });
}

/** The walk's steps as instructions, in order: one observation per current leaf, one instruction per movement. */
export function walkInstructions(walk: Walk): readonly PlannedInstruction[] {
  return walk.steps.flatMap((step): PlannedInstruction[] => step.kind === "observe"
    ? step.checkpoint.observations.map((item) => ({ instruction: { kind: "state", vertex: item.vertex }, occurrence: item.occurrence, entry: item.entry, checkpoint: step.checkpoint.index }))
    : [moveInstruction(step.move)]);
}

export function moveInstruction(move: ResolvedMove): PlannedInstruction {
  const { candidate, before } = move;
  const source = journeyOccurrence(before, candidate.source);
  if (candidate.rule === "transition") return { instruction: { kind: "transition", transition: candidate.edge }, occurrence: source.id, entry: source.entry };
  if (candidate.rule === "composition") return { instruction: { kind: "composition", transition: candidate.edge, source: source.vertex }, occurrence: source.id, entry: source.entry };
  if (candidate.rule !== "exit-continuation") unsupported(`${candidate.edge}: ${candidate.rule} movements have no execution instruction`);
  const child = journeyOccurrence(before, candidate.child!);
  const instruction: Instruction = { kind: "control-flow", transition: candidate.edge, fromExit: child.vertex, ...(candidate.toEntry ? { toEntry: candidate.toEntry } : {}) };
  return { instruction, occurrence: child.id, entry: child.entry };
}

/** Where an instruction sits, for diagnostics: its occurrence and, for an observation, its checkpoint. */
export const whereOf = (item: PlannedInstruction) =>
  `occurrence ${item.occurrence}${item.checkpoint === undefined ? "" : `, checkpoint ${item.checkpoint}`}`;
