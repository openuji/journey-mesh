// The explicit instruction a replayed movement becomes, and where an instruction sits for diagnostics.
import { unsupported } from "../document.js";
import type { Instruction } from "../instruction.js";
import type { Id } from "../model/model.js";
import { journeyOccurrence, type OccurrenceId } from "../semantics/configuration.js";
import type { InvocationReturn, ResolvedMove } from "../semantics/walk.js";

/** An instruction with the occurrence and entry context it runs in, and the checkpoint it belongs to. */
export type PlannedInstruction = Readonly<{
  instruction: Instruction;
  occurrence: OccurrenceId;
  entry: Id;
  checkpoint?: number;
  invocationReturn?: InvocationReturn;
}>;

export function moveInstruction(move: ResolvedMove): PlannedInstruction {
  const { candidate, before, invocationReturn } = move;
  const source = journeyOccurrence(before, candidate.source);
  const returned = invocationReturn ? { invocationReturn } : {};
  if (candidate.rule === "transition") return { instruction: { kind: "transition", transition: candidate.edge }, occurrence: source.id, entry: source.entry, ...returned };
  if (candidate.rule === "composition") return { instruction: { kind: "composition", transition: candidate.edge, source: source.vertex }, occurrence: source.id, entry: source.entry };
  if (candidate.rule === "invocation") return { instruction: { kind: "invocation", transition: candidate.edge, source: source.vertex }, occurrence: source.id, entry: source.entry };
  if (candidate.rule !== "exit-continuation") unsupported(`${candidate.edge}: ${candidate.rule} movements have no execution instruction`);
  const child = journeyOccurrence(before, candidate.child!);
  const instruction: Instruction = { kind: "control-flow", transition: candidate.edge, fromExit: child.vertex, ...(candidate.toEntry ? { toEntry: candidate.toEntry } : {}) };
  return { instruction, occurrence: child.id, entry: child.entry, ...returned };
}

/** Where an instruction sits, for diagnostics: its occurrence and, for an observation, its checkpoint. */
export const whereOf = (item: PlannedInstruction) =>
  `occurrence ${item.occurrence}${item.checkpoint === undefined ? "" : `, checkpoint ${item.checkpoint}`}`;
