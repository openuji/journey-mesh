// Check providers: read a replayed path and declare checks tied to its moves.
// Providers are pure and cannot alter the resolved path; the core validates every move reference.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { snapshot, UjgCompileError, unsupported } from "../errors.js";
import type { OccurrenceId } from "../graph/configuration.js";
import type { InvocationReturn } from "../graph/invocation.js";
import type { Id } from "../modules/core.js";
import type { ModelView, SessionKey } from "./resolver.js";

/** Opaque reference to one replayed movement in a resolved path. */
export type MoveRef = string;

/** One replayed movement in a resolved path, read-only for check providers. */
export type ResolvedPathMove = Readonly<{
  ref: MoveRef;
  /** Zero-based index of the proposal in the resolver's output; unique even when proposal names repeat. */
  proposalIndex: number;
  proposal: string;
  /** Monotonic identifier of the opened session configuration, incremented on every `open` step. */
  sessionInstance: number;
  session: SessionKey;
  edge: Id;
  /** The Journey occurrence that offered the movement. */
  source: OccurrenceId;
  /** The concrete source vertex stay that offered the movement. */
  sourceVertex: OccurrenceId;
  /** The JourneyEntry context of the movement. */
  entry: Id;
  /**
   * Present when this movement exited an invoked Journey and returned to its suspended source stay. `sourceCurrent` is
   * a Graph-lifecycle fact recording whether that very stay still exists at the first following stable configuration
   * that has observable leaves — independent of whether an unrequested sibling `State` operation was emitted. It is
   * absent when no observable stable configuration follows (for example, exiting a root Journey). Anchoring an emitted
   * `ProposedCheck` separately requires a following emitted `State` checkpoint (`atInstruction`).
   */
  invocationReturn?: InvocationReturn & Readonly<{ sourceCurrent?: boolean }>;
  /** Step and resolver provenance for this movement. */
  references: JourneySourceReferences;
}>;

/** Read-only view of a replayed path passed to check providers. */
export type ResolvedPathView = Readonly<{
  moves: readonly ResolvedPathMove[];
}>;

/** A check proposed by a provider against a replayed path. */
export type ProposedCheck = Readonly<{
  kind: string;
  after: MoveRef;
  target?: MoveRef;
  label?: string;
}>;

/** Derives plan checks from a resolved path without altering it. Must be pure (no I/O, no clock). */
export interface CheckProvider {
  checks(path: ResolvedPathView, model: ModelView): readonly ProposedCheck[];
}

/** One replayed move with its instruction index and the completing observation of its following checkpoint. */
export type ReplayedMove = ResolvedPathMove & Readonly<{
  instructionIndex: number;
  /** Index into `Replay.instructions` of the final state observation of the first stable checkpoint after this move. */
  atInstruction?: number;
}>;

/** A validated check resolved to instruction indices in `Replay.instructions`. */
export type PlannedCheck = Readonly<{
  provider: string;
  kind: string;
  atInstruction: number;
  targetInstruction?: number;
  afterEdge: Id;
  targetEdge?: Id;
  label?: string;
  references: JourneySourceReferences;
}>;

const proposedCheckKeys = { kind: true, after: true, target: true, label: true } satisfies Record<keyof ProposedCheck, true>;
const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function pathViewOf(moves: readonly ReplayedMove[]): ResolvedPathView {
  return snapshot({
    moves: moves.map(({ instructionIndex: _i, atInstruction: _a, ...view }) => view)
  });
}

function invokeProvider(name: string, provider: CheckProvider, path: ResolvedPathView, model: ModelView): readonly unknown[] {
  let proposed: unknown;
  try {
    proposed = provider.checks(path, model);
  } catch (error) {
    if (error instanceof UjgCompileError) throw error;
    throw new UjgCompileError("unsupported-feature", `Check provider ${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!Array.isArray(proposed)) unsupported(`Check provider ${name}: checks() must return an array`);
  return proposed;
}

function validateCheckFields(name: string, raw: unknown, index: number): ProposedCheck {
  if (!isPlainObject(raw)) unsupported(`Check provider ${name}: checks[${index}] must be an object`);
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(proposedCheckKeys, key)) unsupported(`Check provider ${name}: checks[${index}] has unknown property ${key}`);
  }
  if (!isNonEmptyString(raw.kind)) unsupported(`Check provider ${name}: checks[${index}].kind must be a nonempty string`);
  if (!isNonEmptyString(raw.after)) unsupported(`Check provider ${name}: checks[${index}].after must be a nonempty MoveRef`);
  if (raw.target !== undefined && !isNonEmptyString(raw.target)) unsupported(`Check provider ${name}: checks[${index}].target must be a nonempty MoveRef`);
  if (raw.label !== undefined && typeof raw.label !== "string") unsupported(`Check provider ${name}: checks[${index}].label must be a string`);
  return raw as unknown as ProposedCheck;
}

function resolveProposedCheck(name: string, item: ProposedCheck, moveByRef: ReadonlyMap<MoveRef, ReplayedMove>): PlannedCheck {
  const afterMove = moveByRef.get(item.after);
  if (!afterMove) unsupported(`Check provider ${name}: unknown move ${item.after}`);
  if (afterMove.atInstruction === undefined) unsupported(`Check provider ${name}: move ${item.after} (${afterMove.edge}) has no following state checkpoint`);
  const targetMove = item.target === undefined ? undefined : moveByRef.get(item.target);
  if (item.target !== undefined && !targetMove) unsupported(`Check provider ${name}: unknown target move ${item.target}`);
  return Object.freeze({
    provider: name,
    kind: item.kind,
    atInstruction: afterMove.atInstruction,
    ...(targetMove === undefined ? {} : { targetInstruction: targetMove.instructionIndex, targetEdge: targetMove.edge }),
    afterEdge: afterMove.edge,
    ...(item.label === undefined ? {} : { label: item.label }),
    references: afterMove.references
  });
}

/** Run every selected check provider against a frozen view of the replayed path and validate each proposed check. */
export function collectChecks(
  model: ModelView,
  moves: readonly ReplayedMove[],
  providers: readonly Readonly<{ name: string; provider: CheckProvider }>[]
): readonly PlannedCheck[] {
  if (!providers.length) return Object.freeze([]);
  const path = pathViewOf(moves);
  const moveByRef = new Map(moves.map((move) => [move.ref, move]));
  const planned: PlannedCheck[] = [];
  for (const { name, provider } of providers) {
    const proposed = invokeProvider(name, provider, path, model);
    for (let index = 0; index < proposed.length; index++) {
      planned.push(resolveProposedCheck(name, validateCheckFields(name, proposed[index], index), moveByRef));
    }
  }
  return Object.freeze(planned);
}
