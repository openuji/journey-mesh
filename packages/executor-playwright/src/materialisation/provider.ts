import type { Locator, Page } from "playwright";
import { keyboardInputModalityId, keyboardTextEntryInputModalityId, pointerInputModalityId, type MemberRecognition, type ResolvedAccessibleLocator, type ResolvedObservationBinding, type SelectionRecognition } from "@journey-mesh/execution-model";
import {
  MaterialisationError, type DerivedLocator, type DerivedMaterialisation, type DerivedMovement, type DerivedStep, type FoundWay, type MaterialisationFailure, type MaterialisationProvider,
  type MovementModalities, type RecognizedMember, type RecognizedMembers, type RecognizedSelection, type RequiredMovement, type Unrecognized
} from "@journey-mesh/plugin";
import type { EntryTarget } from "@journey-mesh/runner";
import { PlaywrightFocus } from "../focus.js";
import { assertPlaywrightLocator, boundLocator, exactNameFeature, isPlaywrightRole, toPlaywrightLocator, toPlaywrightObservationLocator } from "../locators.js";
import { performedModalities, playwrightShortcutExtension } from "../materialization.js";
import { awaitTransientUiGone, type PlaywrightTransientUi } from "../transient.js";
import { searchMoves, type PlaywrightLivePage } from "./discovery.js";
import type { CanonicalEnd, ExpectedStart, IntendedStep, InteractionPolicy, MaterialisedModality, RecognizedObject, RecognizedStructure, Unknown } from "./policy.js";
import { PlaywrightRecognition } from "./recognition.js";
import { activeSurface, containersAround, describeObject, endOf, findObject, openContainers, stepsTo, widgetsOf } from "./structure.js";

/**
 * Brings the recognized page, the configured policy and the fallback search together. The policy alone says what
 * is intended. Where the user was observed decides only how a fallback starts.
 */

/** Changes whenever the same page and the same policy can give a different document. */
export const materialisationProviderVersion = "1";

/** The pages of the live session. */
export type PlaywrightPages = Readonly<{ pageFor(operation: EntryTarget): Promise<PlaywrightLivePage & Readonly<{ transientUi?: PlaywrightTransientUi }>> }>;
/** A policy with the options it parsed. */
export type ConfiguredPolicy = Readonly<{ policy: InteractionPolicy; options: unknown }>;

/** What a page is read for beyond the policy: the attribute of an object that carries the value of an EntryBinding. Without it a page declares none. */
export type PageReads = Readonly<{ entryBindingAttribute?: string }>;

/** How long focus must stay put before a page is read. */
const quietMs = 500;
const byModality: Readonly<Record<MaterialisedModality, string>> = {
  [keyboardInputModalityId]: "by keyboard", [pointerInputModalityId]: "by pointer", [keyboardTextEntryInputModalityId]: "by typing"
};

/** A movement invokes a Command where one is observed; one without it crosses to an adjacent State. */
const invokesCommand = ({ observation }: RequiredMovement): boolean => observation !== undefined;
const nameOf = ({ transition }: RequiredMovement): string => transition.label ? `${transition.label} (${transition.id})` : transition.id;
const failure = (kind: MaterialisationFailure["kind"], movement: RequiredMovement, message: string, options?: ErrorOptions): MaterialisationError =>
  new MaterialisationError({ kind, message: `${nameOf(movement)}: ${message}` }, options);

function modalityOf(movement: RequiredMovement, id: string): MaterialisedModality {
  const modality = performedModalities.find((item) => item === id);
  if (!modality) throw failure("unsupported-interaction", movement, `Playwright derives no way through ${id}`);
  return modality;
}

/** One movement on a page that was read for it. */
type Reading = Readonly<{
  movement: RequiredMovement;
  live: PlaywrightLivePage;
  visit: PageVisit;
  structure: RecognizedStructure;
  target: RecognizedObject;
  /** The object the user was observed at. */
  position?: RecognizedObject;
}>;

export class PlaywrightMaterialisationProvider implements MaterialisationProvider {
  private readonly visits = new WeakMap<Page, PageVisit>();
  private readonly structures: RecognizedStructure[] = [];

  constructor(private readonly configured: ConfiguredPolicy, private readonly pages: PlaywrightPages, private readonly reads: PageReads = {}) {}

  /** Only an InputModalityProfile says that text is entered; a Command alone does not. */
  modalitiesFor({ requiredInputModalityProfiles }: RequiredMovement): readonly MaterialisedModality[] {
    return requiredInputModalityProfiles.length ? performedModalities : performedModalities.filter((id) => id !== keyboardTextEntryInputModalityId);
  }

  async derive(movement: RequiredMovement, modalities: MovementModalities): Promise<DerivedMovement> {
    const reading = await this.read(movement);
    const { structure, target, position, visit } = reading;
    this.structures.push(structure);
    const start = this.expectedStart(visit, structure);
    const modality = modalityOf(movement, modalities.canonical);
    const intent = this.intended(reading, modality, start);
    if ("unknown" in intent) throw failure("unknown-intent", movement, `the intended way is not known: ${intent.unknown}`);
    const canonical = await this.materialisation(reading, modality, intent.steps, "at" in start && start.at === "object" ? start.object : undefined);
    visit.last = { movement, target, before: structure, ...(intent.steps.some(({ kind }) => kind === "shortcut") ? { shortcut: true } : {}) };
    return {
      ...(canonical ? { ways: { canonical, fallbacks: await this.fallbacks(reading, modalities.fallbacks) } } : {}),
      expectedStart: "unknown" in start ? `unknown: ${start.unknown}` : start.at === "document" ? "the start of the document" : describeObject(start.object),
      actualPosition: position ? describeObject(position) : "the document, where no object has focus"
    };
  }

  async search(movement: RequiredMovement, modalityId: string): Promise<FoundWay> {
    const modality = modalityOf(movement, modalityId);
    if (modality === pointerInputModalityId) return { none: "the pointer reaches an object in one way only" };
    const reading = await this.read(movement);
    const { live, visit, structure, target, position } = reading;
    if (!position || !await visit.locatorFor(position, movement)) return { none: `no locator can name where the user is (${position ? describeObject(position) : "at no object"}), so a way from there could not be checked` };
    const widget = widgetsOf(activeSurface(structure)).find(({ items }) => items.some(({ key }) => key === target.key));
    const typed = modality === keyboardTextEntryInputModalityId;
    const searched = await searchMoves({ live, recognition: visit.recognition, from: position, to: target, ...(widget ? { widget } : {}), focus: typed ? "dom" : "object" });
    if ("none" in searched) return searched;
    const found = await this.materialisation(reading, modality, stepsTo(target, searched.moves, endOf({ modality, target, command: invokesCommand(movement) })), position);
    return found ? { found } : { none: `the user is at ${describeObject(target)} already` };
  }

  /**
   * The members of one collection as the page shows them, each by a locator that finds it alone among the members
   * around it, in the order the page shows them. Nothing is sent. Where a user is meant to arrive is the policy's, and
   * where focus is, is what was observed: they are reported side by side, and the second never stands for the first.
   */
  async recognize(target: EntryTarget, recognition: MemberRecognition): Promise<RecognizedMembers | Unrecognized> {
    const { collection } = recognition;
    const { live, transientUi, visit } = await this.pageOf(target);
    const reading = await visit.readMembers(recognition, live, transientUi);
    if (!reading) return await visit.readNone(recognition, live) ?? { unrecognized: `no member of ${collection} is on the page, and nothing on it says that there are none` };
    const { structure, targets, position, complete } = reading;
    this.structures.push(structure);
    const qualified = await visit.qualifiedBy(recognition);
    const members = await Promise.all(targets.map((object) => visit.memberOf(object, recognition, qualified)));
    if (!recognition.arrival) return { members, complete };
    const start = this.expectedStart(visit, structure);
    if ("unknown" in start) throw new MaterialisationError({ kind: "unknown-intent", message: `where a user arrives at ${collection} is not known: ${start.unknown}` });
    const intended = start.at === "object" ? targets.findIndex(({ key }) => key === start.object.key) : -1;
    if (intended < 0) throw new MaterialisationError({ kind: "unknown-intent", message: `a user is not meant to arrive at a member of ${collection}, but at ${start.at === "object" ? describeObject(start.object) : "the start of the document"}` });
    const focused = targets.findIndex(({ key }) => key === position?.key);
    return { members, complete, arrival: { intended, ...(focused < 0 ? {} : { focused }) } };
  }

  /**
   * The value that the object a Command is invoked on declares for the entry it selects, in the attribute that the
   * executor is configured to read it from. Nothing is sent, and nothing is made of the value here.
   */
  async recognizeSelection(target: EntryTarget, selection: SelectionRecognition): Promise<RecognizedSelection | Unrecognized> {
    const { entryBindingAttribute: attribute } = this.reads;
    if (attribute === undefined) return { unrecognized: `no attribute is configured to read the entry that ${selection.selector} selects from, so nothing on the page declares it` };
    const { live, transientUi, visit } = await this.pageOf(target);
    const value = await visit.readAttribute(selection, attribute, live, transientUi);
    return typeof value === "string" ? { value } : { unrecognized: `${value.none} for the entry that ${selection.selector} selects` };
  }

  unusedOptions(): readonly string[] {
    const { policy, options } = this.configured;
    return policy.unusedOptions?.(options, this.structures) ?? [];
  }

  /** The page a step is at, with what has been shown of it in this session. */
  private async pageOf(step: EntryTarget) {
    const { transientUi, ...live } = await this.pages.pageFor(step);
    let visit = this.visits.get(live.page);
    if (!visit) { visit = new PageVisit(live.page); this.visits.set(live.page, visit); }
    return { live, transientUi, visit };
  }

  private async read(movement: RequiredMovement): Promise<Reading> {
    const { live, transientUi, visit } = await this.pageOf(movement);
    return { movement, live, visit, ...await visit.recognize(movement, live, transientUi) };
  }

  /** From where the canonical way of the movement before was meant to end, whatever was observed since. */
  private expectedStart({ last }: PageVisit, structure: RecognizedStructure): ExpectedStart | Unknown {
    const { policy, options } = this.configured;
    const end: CanonicalEnd = last ? { kind: "movement", target: last.target, before: last.before, ...(last.shortcut ? { shortcut: true } : {}) } : { kind: "entry" };
    const start = policy.startAfter(end, structure, options);
    return last && "unknown" in start ? { unknown: `where the user is after ${nameOf(last.movement)} is not known, because ${start.unknown}` } : start;
  }

  private intended({ movement, target, structure }: Reading, modality: MaterialisedModality, start: ExpectedStart | Unknown) {
    const { policy, options } = this.configured;
    return policy.canonical({ modality, target, command: invokesCommand(movement), start, structure }, options);
  }

  /** The same policy from where the user was observed. One that cannot be derived, or checked when it is needed, is left out. */
  private async fallbacks(reading: Reading, modalities: readonly string[]): Promise<readonly DerivedMaterialisation[]> {
    const { movement, structure, visit, position } = reading;
    const found: DerivedMaterialisation[] = [];
    const isHere = position && findObject(activeSurface(structure), position.key) && await visit.locatorFor(position, movement);
    for (const modality of modalities.map((id) => modalityOf(movement, id))) {
      if (modality !== pointerInputModalityId && !isHere) continue;
      const intent = this.intended(reading, modality, position ? { at: "object", object: position } : { at: "document" });
      const way = "unknown" in intent ? undefined : await this.materialisation(reading, modality, intent.steps, position);
      if (way) found.push(way);
    }
    return found;
  }

  /** Nothing where no step is needed: there is nothing to declare then. */
  private async materialisation(
    { movement, live, visit, target }: Reading, modalityId: MaterialisedModality, steps: readonly IntendedStep[], from?: RecognizedObject
  ): Promise<DerivedMaterialisation | undefined> {
    if (!steps.length) return undefined;
    const locatorOf = async (object: RecognizedObject): Promise<DerivedLocator> => {
      const locator = await visit.locatorFor(object, movement);
      if (!locator) throw failure("recognition", movement, `no locator can name ${describeObject(object)}, because its role and name do not identify it alone`);
      return locator;
    };
    const derived: DerivedMaterialisation["steps"][number][] = [];
    for (const step of steps) {
      if (step.kind === "move" && modalityId !== pointerInputModalityId && !Object.hasOwn(live.keyboard.moves, step.moveKindId)) {
        throw failure("unsupported-interaction", movement, `the keyboard of this executor has no key for ${step.moveKindId}`);
      }
      derived.push(await derivedStep(step, locatorOf));
    }
    const start = from && modalityId !== pointerInputModalityId ? { start: await locatorOf(from) } : {};
    const how = steps.some(({ kind }) => kind === "shortcut") ? "by shortcut" : byModality[modalityId];
    return { label: `${target.name || target.role}, ${how}`, modalityId, ...start, steps: derived };
  }
}

/** The step of a way that an intended step is, naming the objects it acts at. */
async function derivedStep(step: IntendedStep, locatorOf: (object: RecognizedObject) => Promise<DerivedLocator>): Promise<DerivedStep> {
  // The keys that were meant are written down, so that a page that lists its shortcuts in another order, or lists others, does not change them.
  if (step.kind === "shortcut") return { kind: "shortcut", locator: await locatorOf(step.on), extensions: { [playwrightShortcutExtension]: { keys: step.keys } } };
  const at = step.kind === "move" ? step.to : step.on;
  const locator = at ? { locator: await locatorOf(at) } : {};
  return step.kind === "move" ? { kind: "move", moveKindId: step.moveKindId, ...locator } : { kind: "activation", ...locator };
}

/** The members of a collection that a page shows, with the page they were read in. */
type MemberReading = Readonly<{ structure: RecognizedStructure; targets: readonly RecognizedObject[]; position?: RecognizedObject; complete: boolean }>;

/** What one page has shown in this session, and the movement that led to what it shows now. */
class PageVisit {
  readonly recognition: PlaywrightRecognition;
  last?: Readonly<{ movement: RequiredMovement; target: RecognizedObject; before: RecognizedStructure; shortcut?: true }>;
  private readonly openers = new Map<string, readonly RecognizedObject[]>();
  /** The authored locators of the objects that movements act on, by object. */
  private readonly authored = new Map<string, Readonly<{ segment?: string; locator: ResolvedAccessibleLocator }>>();

  constructor(private readonly page: Page) { this.recognition = new PlaywrightRecognition(page); }

  async recognize(movement: RequiredMovement, { timeoutMs, signal }: PlaywrightLivePage, transientUi?: PlaywrightTransientUi): Promise<Pick<Reading, "structure" | "target" | "position">> {
    const bindings = targetBindings(movement);
    if (!bindings) throw failure("unresolved-structure", movement, "nothing in the model says which object it acts on");
    const locator = await toPlaywrightObservationLocator(this.page, bindings);
    const settled = { timeoutMs, signal };
    await assertPlaywrightLocator(locator, 1, settled).catch((cause: Error) => { throw failure("recognition", movement, `the object it acts on was not recognized: ${cause.message}`, { cause }); });
    await awaitTransientUiGone(this.page, transientUi, "The page is read", settled);
    await new PlaywrightFocus(this.page).settled({ quietMs, ...settled });
    const { structure, targets, position } = await this.recognition.recognize(locator, (container) => this.openersOf(container));
    const [target, ...others] = targets;
    if (!target || others.length) throw failure("recognition", movement, `its locator matches ${targets.length} objects, and it must match exactly one`);
    if (!movement.observation) requireItem(movement, structure, target);
    const authored = boundLocator(movement);
    if (authored) this.authored.set(target.key, { segment: movement.segment, locator: authored });
    return { structure, target, ...(position ? { position } : {}) };
  }

  /** The visible objects that `bindings` find, once the page is quiet; none where nothing of them shows. */
  private async shown(bindings: readonly ResolvedObservationBinding[], { timeoutMs, signal }: PlaywrightLivePage, transientUi?: PlaywrightTransientUi): Promise<Locator | undefined> {
    const locator = (await toPlaywrightObservationLocator(this.page, bindings)).filter({ visible: true });
    if (!await locator.first().waitFor({ state: "visible", timeout: timeoutMs }).then(() => true, () => false)) return undefined;
    const settled = { timeoutMs, signal };
    await awaitTransientUiGone(this.page, transientUi, "The page is read", settled);
    await new PlaywrightFocus(this.page).settled({ quietMs, ...settled });
    return locator;
  }

  /** The members a model asks for that the page shows, in the order it shows them, with what is known of how complete they are. */
  async readMembers({ members }: MemberRecognition, live: PlaywrightLivePage, transientUi?: PlaywrightTransientUi): Promise<MemberReading | undefined> {
    const locator = await this.shown(members, live, transientUi);
    if (!locator) return undefined;
    const { structure, targets, position } = await this.recognition.recognize(locator, (container) => this.openersOf(container));
    // Whatever a member is in, a page may be showing only some of it: a part that cannot be read, or one that is still loading.
    const unread = new Set(structure.surfaces.flatMap(({ stops }) => stops.flatMap((stop) => stop.kind === "opaque" ? stop.contents.map(({ key }) => key) : [])));
    const loading = await locator.evaluateAll((elements) => elements.some((element) => element.closest('[aria-busy="true"]') !== null));
    return { structure, targets, ...(position ? { position } : {}), complete: !loading && !targets.some(({ key }) => unread.has(key)) };
  }

  /**
   * What a page that shows no member says of the collection: that it is empty, where the member it lies in is on the page
   * alone and nothing in it is loading, and that it may not be, where that is loading. Nothing says either where a
   * collection lies in no member, or where none that it lies in is found, because a page that was not read shows none.
   */
  async readNone({ within }: MemberRecognition, { timeoutMs }: PlaywrightLivePage): Promise<RecognizedMembers | undefined> {
    const innermost = within.at(-1);
    if (!innermost) return undefined;
    const around = (await toPlaywrightLocator(this.page, { ...innermost, contexts: [...within.slice(0, -1), ...innermost.contexts] })).filter({ visible: true });
    const found = await around.first().waitFor({ state: "visible", timeout: timeoutMs }).then(() => around.count(), () => 0);
    if (found !== 1) return undefined;
    const loading = await around.evaluate((element) => element.closest('[aria-busy="true"]') !== null);
    return { members: [], complete: !loading };
  }

  /** The attribute of the one visible object that the Command of a selection is invoked on, or why there is none. */
  async readAttribute({ target }: SelectionRecognition, attribute: string, live: PlaywrightLivePage, transientUi?: PlaywrightTransientUi): Promise<string | Readonly<{ none: string }>> {
    const locator = await this.shown(target, live, transientUi);
    if (!locator) return { none: "the object it is invoked on is not on the page" };
    const found = await locator.count();
    if (found !== 1) return { none: `the object it is invoked on is matched ${found} times, and must be matched once` };
    return await locator.getAttribute(attribute) || { none: `the object it is invoked on has no ${attribute}` };
  }

  /** The keys of the objects that each qualifier matches, within the members around the collection. */
  async qualifiedBy({ qualifiers }: MemberRecognition): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const found = await Promise.all(qualifiers.map(async (qualifier) => [qualifier.id, new Set((await this.recognition.keysOf(await toPlaywrightLocator(this.page, qualifier))).filter((key) => key !== undefined))] as const));
    return new Map(found);
  }

  /** A member by the locator the model declares for it when that matches it alone, or else by its role and whole name. */
  async memberOf(object: RecognizedObject, { collection, within }: MemberRecognition, qualified: ReadonlyMap<string, ReadonlySet<string>>): Promise<RecognizedMember> {
    const matches = Object.fromEntries([...qualified].map(([id, keys]) => [id, keys.has(object.key)]));
    const declared = [...qualified].find(([, keys]) => keys.size === 1 && keys.has(object.key));
    if (declared) return { locator: { declared: declared[0] }, matches };
    const named = await this.byRoleAndName(object, within);
    if (!named) throw new MaterialisationError({ kind: "recognition", message: `a member of ${collection} cannot be told from the others: ${describeObject(object)} is named by no locator of the model, and its role and name do not identify it alone` });
    return { locator: named, matches };
  }

  /**
   * A locator that matches this object alone: the authored one of its journey item, or its role and whole name. It is
   * found inside the innermost of the members around the movement that holds the object, so the same control in another
   * member is not matched by it.
   */
  async locatorFor(object: RecognizedObject, movement: RequiredMovement): Promise<DerivedLocator | undefined> {
    const authored = this.authored.get(object.key);
    const scopes = scopesOf(movement);
    if (authored && authored.segment === movement.segment && await this.identifies(authored.locator, object)) {
      // An authored locator was lowered inside the members around its movement, which are the first of its contexts.
      const { contexts } = authored.locator;
      const within = scopes.find((scope) => scope.every(({ id }, index) => id === contexts[index]?.id));
      return { declared: authored.locator.id, ...(within ? { within } : {}) };
    }
    for (const within of scopes) {
      const named = await this.byRoleAndName(object, within);
      if (named) return { ...named, within };
    }
    return this.byRoleAndName(object);
  }

  /** The role and whole name of an object as a locator, when that matches it alone within `contexts`. */
  private async byRoleAndName(object: RecognizedObject, contexts: readonly ResolvedAccessibleLocator[] = []): Promise<DerivedLocator | undefined> {
    const { role, name: accessibleName } = object;
    if (!accessibleName || !isPlaywrightRole(role)) return undefined;
    const features = { [exactNameFeature]: "true" };
    const locator = { id: describeObject(object), role, accessibleName, contexts, features: Object.entries(features).map(([name, value]) => ({ id: name, name, value })) };
    return await this.identifies(locator, object) ? { role, accessibleName, features } : undefined;
  }

  private async identifies(locator: ResolvedAccessibleLocator, { key }: RecognizedObject): Promise<boolean> {
    const keys = await this.recognition.keysOf(await toPlaywrightLocator(this.page, locator));
    return keys.length === 1 && keys[0] === key;
  }

  /** A container that was not there before the last movement was opened by it, and so by what opened the containers around that. */
  private openersOf(container: string): readonly RecognizedObject[] {
    if (this.last && !openContainers(this.last.before).has(container)) {
      const { before, target } = this.last;
      this.openers.set(container, [target, ...containersAround(before, target.key).flatMap(({ openers }) => openers)]);
    }
    return this.openers.get(container) ?? [];
  }
}

/** The members that a movement lies at or in, outermost first, from the whole chain around either of its ends to the outermost member alone. */
function scopesOf({ sourceLocator, destinationLocator }: RequiredMovement): readonly (readonly ResolvedAccessibleLocator[])[] {
  const chains = [sourceLocator, destinationLocator].flatMap((end) => end ? [[...end.within, end.locator]] : []);
  return chains.flatMap((chain) => chain.map((_member, drop) => chain.slice(0, chain.length - drop)));
}

/** The object of a Command, or else the object that stands for the State a movement leads to. */
function targetBindings({ observation, destination }: RequiredMovement): readonly ResolvedObservationBinding[] | undefined {
  if (observation) return observation.bindings;
  // The States of an object, such as being selected, hold only once the movement was taken.
  return destination?.bindings.map((binding) => ({
    ...binding, locators: binding.locators.map((locator) => ({ ...locator, features: locator.features.filter(({ name }) => name === exactNameFeature) }))
  }));
}

/** Without a Command, only the pattern of a widget says that going to an item and activating it takes the movement. */
function requireItem(movement: RequiredMovement, structure: RecognizedStructure, { key, ...target }: RecognizedObject): void {
  const isItem = containersAround(structure, key).some((container) => "items" in container && container.items.some((item) => item.key === key));
  if (!isItem) throw failure("unresolved-structure", movement, `${describeObject(target)} is not an item of a recognized widget, so nothing says how to get there without a Command`);
}
