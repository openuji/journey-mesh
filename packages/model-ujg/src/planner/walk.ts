// Where a planned instruction sits, for diagnostics.
import type { Instruction } from "../instruction.js";
import type { Id } from "../modules/core.js";
import type { OccurrenceId } from "../semantics/configuration.js";

/** An instruction with the occurrence and entry context it runs in, and the checkpoint it belongs to. */
export type PlannedInstruction = Readonly<{
  instruction: Instruction;
  occurrence: OccurrenceId;
  entry: Id;
  checkpoint?: number;
}>;

/** Where an instruction sits, for diagnostics: its occurrence and, for an observation, its checkpoint. */
export const whereOf = (item: PlannedInstruction) =>
  `occurrence ${item.occurrence}${item.checkpoint === undefined ? "" : `, checkpoint ${item.checkpoint}`}`;
