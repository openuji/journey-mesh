// The explicit instruction a replayed movement becomes, and where an instruction sits for diagnostics.
import type { Instruction } from "../instruction.js";
import type { Id } from "../model/model.js";
import type { OccurrenceId } from "../semantics/configuration.js";
import type { SemanticKernel } from "../semantics/kernel.js";
import type { InvocationReturn, ResolvedMove } from "../semantics/walk.js";

/** An instruction with the occurrence and entry context it runs in, and the checkpoint it belongs to. */
export type PlannedInstruction = Readonly<{
  instruction: Instruction;
  occurrence: OccurrenceId;
  entry: Id;
  checkpoint?: number;
  invocationReturn?: InvocationReturn;
}>;

export function moveInstruction(kernel: SemanticKernel, move: ResolvedMove): PlannedInstruction {
  const { instruction, occurrence, entry } = kernel.instruction(move.before, move.candidate);
  return { instruction, occurrence, entry, ...(move.invocationReturn ? { invocationReturn: move.invocationReturn } : {}) };
}

/** Where an instruction sits, for diagnostics: its occurrence and, for an observation, its checkpoint. */
export const whereOf = (item: PlannedInstruction) =>
  `occurrence ${item.occurrence}${item.checkpoint === undefined ? "" : `, checkpoint ${item.checkpoint}`}`;
