// Option parsing and validation for the built-in `scenario` selector using only existing UJG IRIs.
// The host treats `resolver.options` as opaque structured data; unknown keys and unknown IRIs fail closed here.
import { unsupported } from "../../../errors.js";
import type { Direction } from "../../../graph/edges.js";
import type { UjgModel } from "../../../model/model.js";
import type { Id } from "../../../modules/core.js";
import { fixtureMembers, type MemberRequirement } from "../../members.js";
import type { CompletionMode } from "../../resolver.js";

/** Constrains the next permitted Graph movement using existing UJG IRIs (at least one movement field required). */
export type MoveSelection = Readonly<{
  command?: Id;
  transition?: Id;
  journey?: Id;
  state?: Id;
  target?: Id;
  direction?: Direction;
  effect?: Id;
  step?: Id;
}>;

/** Requests explicit observation of a designated active State stay without taking a movement. */
export type ObserveSelection = Readonly<{ observe: Id; journey?: Id; step?: Id }>;

/** Requests navigating an active StateCollection to the single member matching `locator`. */
export type MemberSelection = Readonly<{ member: Readonly<{ collection: Id; locator: Id }>; step?: Id }>;

export type SelectionItem = MoveSelection | ObserveSelection | MemberSelection;

export type ScenarioOptions = Readonly<{
  /** Fixture member requirements mapping StateCollection IRIs to locator IRIs. */
  members?: Readonly<Record<Id, Id>>;
  /** Ordered explicit selections for the intended experience (empty array = zero optional moves). */
  select?: readonly SelectionItem[];
  /** Active-invocation completion rule (default: `"reject-active-invocations"`). */
  completion?: CompletionMode;
}>;

export type ParsedScenarioOptions = Readonly<{
  members: readonly MemberRequirement[];
  select?: readonly SelectionItem[];
  completion: CompletionMode;
}>;

const optionKeys = { members: true, select: true, completion: true } as const satisfies Record<keyof ScenarioOptions, true>;
const moveMatcherKeys = { command: true, transition: true, journey: true, state: true, target: true, direction: true, effect: true } as const satisfies Record<Exclude<keyof MoveSelection, "step">, true>;
const moveKeys = { ...moveMatcherKeys, step: true } as const satisfies Record<keyof MoveSelection, true>;
const observeKeys = { observe: true, journey: true, step: true } as const satisfies Record<keyof ObserveSelection, true>;
const memberKeys = { member: true, step: true } as const satisfies Record<keyof MemberSelection, true>;
const memberTargetKeys = { collection: true, locator: true } as const satisfies Record<"collection" | "locator", true>;
const completionModes = { "reject-active-invocations": true, "allow-active-invocations": true } as const satisfies Record<CompletionMode, true>;
const directions = { forward: true, backward: true } as const satisfies Record<Direction, true>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function assertKnownKeys(object: Record<string, unknown>, allowed: Readonly<Record<string, true>>, label: string): void {
  for (const key of Object.keys(object)) if (!Object.hasOwn(allowed, key)) unsupported(`${label} has no option ${key}`);
}

function readIri(value: unknown, label: string, exists: (id: Id) => boolean, kind: string): Id {
  if (typeof value !== "string" || !value) unsupported(`${label} must be a nonempty ${kind} IRI`);
  if (!exists(value)) unsupported(`${label}: unknown ${kind} ${value}`);
  return value;
}

function optionalIri(value: unknown, label: string, exists: (id: Id) => boolean, kind: string): Id | undefined {
  return value === undefined ? undefined : readIri(value, label, exists, kind);
}

function parseObserveItem(model: UjgModel, raw: Record<string, unknown>, label: string): ObserveSelection {
  assertKnownKeys(raw, observeKeys, label);
  const observe = readIri(raw.observe, `${label}.observe`, (id) => model.graph.vertices.get(id)?.kind === "state", "State");
  const journey = optionalIri(raw.journey, `${label}.journey`, (id) => model.graph.journeys.has(id), "Journey");
  const step = optionalIri(raw.step, `${label}.step`, (id) => model.scenario.steps.has(id), "Step");
  return Object.freeze({ observe, ...(journey ? { journey } : {}), ...(step ? { step } : {}) });
}

function parseMemberItem(model: UjgModel, raw: Record<string, unknown>, label: string): MemberSelection {
  assertKnownKeys(raw, memberKeys, label);
  if (!isRecord(raw.member)) unsupported(`${label}.member must be an object with collection and locator IRIs`);
  assertKnownKeys(raw.member, memberTargetKeys, `${label}.member`);
  const collection = readIri(raw.member.collection, `${label}.member.collection`, (id) => model.graph.stateCollections.has(id), "StateCollection");
  const locator = readIri(raw.member.locator, `${label}.member.locator`, (id) => model.observability.locators.has(id), "locator");
  const step = optionalIri(raw.step, `${label}.step`, (id) => model.scenario.steps.has(id), "Step");
  return Object.freeze({ member: Object.freeze({ collection, locator }), ...(step ? { step } : {}) });
}

function parseDirection(value: unknown, label: string): Direction | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !Object.hasOwn(directions, value)) unsupported(`${label} must be forward or backward`);
  return value as Direction;
}

const hasTransition = (model: UjgModel) => (id: Id) => model.graph.transitions.has(id) || model.graph.entryTransitions.has(id);

function parseMoveFields(model: UjgModel, raw: Record<string, unknown>, label: string): MoveSelection {
  const command = optionalIri(raw.command, `${label}.command`, (id) => model.graph.commands.has(id), "Command");
  const transition = optionalIri(raw.transition, `${label}.transition`, hasTransition(model), "transition");
  const journey = optionalIri(raw.journey, `${label}.journey`, (id) => model.graph.journeys.has(id), "Journey");
  const state = optionalIri(raw.state, `${label}.state`, (id) => model.graph.vertices.has(id), "vertex");
  const target = optionalIri(raw.target, `${label}.target`, (id) => model.graph.vertices.has(id), "vertex");
  const direction = parseDirection(raw.direction, `${label}.direction`);
  const effect = optionalIri(raw.effect, `${label}.effect`, (id) => model.effect.effects.has(id), "Effect");
  const step = optionalIri(raw.step, `${label}.step`, (id) => model.scenario.steps.has(id), "Step");
  return Object.freeze({
    ...(command && { command }), ...(transition && { transition }), ...(journey && { journey }), ...(state && { state }),
    ...(target && { target }), ...(direction && { direction }), ...(effect && { effect }), ...(step && { step })
  });
}

function parseSelectionItem(model: UjgModel, raw: unknown, index: number): SelectionItem {
  const label = `Resolver scenario select[${index}]`;
  if (!isRecord(raw)) unsupported(`${label} must be an object`);
  if ("observe" in raw) return parseObserveItem(model, raw, label);
  if ("member" in raw) return parseMemberItem(model, raw, label);
  assertKnownKeys(raw, moveKeys, label);
  const item = parseMoveFields(model, raw, label);
  if (!Object.keys(moveMatcherKeys).some((key) => key in item)) unsupported(`${label} must specify at least one of ${Object.keys(moveMatcherKeys).join(", ")}`);
  return item;
}

function parseCompletion(value: unknown): CompletionMode {
  if (value === undefined) return "reject-active-invocations";
  if (typeof value !== "string" || !Object.hasOwn(completionModes, value)) {
    unsupported(`Resolver scenario completion must be one of ${Object.keys(completionModes).join(", ")}`);
  }
  return value as CompletionMode;
}

/** Validate and normalize `resolver.options` for the built-in `scenario` selector. */
export function scenarioOptions(model: UjgModel, raw: Readonly<Record<string, unknown>> = {}): ParsedScenarioOptions {
  assertKnownKeys(raw as Record<string, unknown>, optionKeys, "Resolver scenario");
  const members = fixtureMembers(model, "Resolver scenario members", raw.members);
  const completion = parseCompletion(raw.completion);
  if (raw.select === undefined) return Object.freeze({ members, completion });
  if (!Array.isArray(raw.select)) unsupported("Resolver scenario select must be an array");
  return Object.freeze({ members, completion, select: Object.freeze(raw.select.map((item, index) => parseSelectionItem(model, item, index))) });
}

/** Convenience accessor returning validated fixture member requirements from `scenario` options. */
export const scenarioMemberOptions = (model: UjgModel, raw?: Readonly<Record<string, unknown>>): readonly MemberRequirement[] =>
  scenarioOptions(model, raw).members;
