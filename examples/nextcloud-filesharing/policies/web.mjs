import { keyboardInputModalityId, previousStopMoveKindId } from "@journey-mesh/execution-model";
import { booleanOption, knownOptions, optionsObject, requiredString } from "@journey-mesh/plugin";
import { accessibleNavigation, activeSurface, playwrightExecutorPlugin } from "@journey-mesh/executor-playwright/plugin";

const isAttached = (stop) => stop.kind === "widget" && Boolean(stop.owner ?? stop.parent);
const objectsOf = (stop) => stop.kind === "object" ? [stop.object] : stop.kind === "widget" ? stop.items : stop.contents;
const isLanding = (stop) => stop.kind === "opaque" || (!isAttached(stop) && objectsOf(stop).some(({ focus }) => focus === "stop"));

function parseControlRef(value, label) {
  const ref = optionsObject(value, label);
  knownOptions(ref, ["role", "name"]);
  if (typeof ref.name !== "string") throw new Error(`${label}.name must be a string`);
  return { role: requiredString(ref.role, `${label}.role`), name: ref.name };
}

function uniqueControl(structure, ref) {
  const matches = activeSurface(structure).stops.flatMap(objectsOf).filter((obj) => obj.role === ref.role && obj.name === ref.name);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Nextcloud 34 web interaction policy extending WAI-ARIA `accessible-navigation` with explicit,
 * structure-derived rules for Nextcloud's Login, Files and Sharing views:
 * - Track scripted initial focus on configured entry controls (e.g. Login account textbox).
 * - Wrap backward (`Shift+Tab`) from document start when the target is closer to the end of the page.
 * - Track `vue-select` combobox auto-activation of the first suggestion option after typing.
 * - Track Nextcloud's Share Permissions initial focus after recipient selection closes the search combobox.
 * - Treat focus loss after a row-removing button activation as returning to document start.
 */
export const nextcloudWebNavigation = {
  name: "nextcloud-web",
  version: "1",

  parse(options) {
    knownOptions(options, ["overrides", "wrapFromDocument", "entryFocus", "comboboxActiveFirstOption", "afterSelection", "afterRemovedButton"]);
    const base = accessibleNavigation.parse(options.overrides === undefined ? {} : { overrides: options.overrides });
    const wrapFromDocument = booleanOption(options.wrapFromDocument, true);
    const comboboxActiveFirstOption = booleanOption(options.comboboxActiveFirstOption, false);
    const entryFocus = options.entryFocus === undefined ? undefined : parseControlRef(options.entryFocus, "entryFocus");
    const afterSelection = options.afterSelection === undefined ? undefined : parseControlRef(options.afterSelection, "afterSelection");
    const afterRemovedButton = options.afterRemovedButton;
    if (afterRemovedButton !== undefined && afterRemovedButton !== "document") {
      throw new Error('afterRemovedButton must be "document"');
    }
    return {
      base, wrapFromDocument, comboboxActiveFirstOption,
      ...(entryFocus ? { entryFocus } : {}),
      ...(afterSelection ? { afterSelection } : {}),
      ...(afterRemovedButton ? { afterRemovedButton } : {})
    };
  },

  canonical(movement, options) {
    if (options.wrapFromDocument && movement.modality === keyboardInputModalityId && "at" in movement.start && movement.start.at === "document") {
      const stops = activeSurface(movement.structure).stops;
      const to = stops.findIndex((stop) => stop.kind === "object" && stop.object.key === movement.target.key);
      if (to >= 0 && stops[to].object.focus === "stop") {
        const leading = stops.slice(0, to).filter(isLanding);
        const trailing = stops.slice(to + 1).filter(isLanding);
        if (trailing.length < leading.length && !trailing.some((stop) => stop.kind === "opaque")) {
          const steps = Array.from({ length: trailing.length + 1 }, (_, index) => ({
            kind: "move",
            moveKindId: previousStopMoveKindId,
            ...(index === trailing.length ? { to: movement.target } : {})
          }));
          return { steps: [...steps, { kind: "activation" }] };
        }
      }
    }
    return accessibleNavigation.canonical(movement, options.base);
  },

  startAfter(end, structure, options) {
    if (end.kind === "entry" && options.entryFocus) {
      const focused = uniqueControl(structure, options.entryFocus);
      if (focused) return { at: "object", object: focused };
    }
    if (end.kind === "movement" && options.comboboxActiveFirstOption && end.target.role === "combobox") {
      const owned = activeSurface(structure).stops.find((stop) => stop.kind === "widget" && stop.owner === end.target.key);
      if (owned && owned.items.length > 0) return { at: "object", object: owned.items[0] };
    }
    const base = accessibleNavigation.startAfter(end, structure, options.base);
    if (!("unknown" in base)) return base;
    if (end.kind === "movement") {
      if (options.afterSelection && end.target.role === "option") {
        const matched = uniqueControl(structure, options.afterSelection);
        if (matched) return { at: "object", object: matched };
      }
      if (options.afterRemovedButton === "document" && end.target.role === "button") {
        return { at: "document" };
      }
    }
    return base;
  },

  unusedOptions(options, structures) {
    const unused = [...(accessibleNavigation.unusedOptions?.(options.base, structures) ?? [])];
    if (options.entryFocus && !structures.some((structure) => uniqueControl(structure, options.entryFocus))) {
      unused.push(`entryFocus ${options.entryFocus.role} "${options.entryFocus.name}" matched no control`);
    }
    if (options.afterSelection && !structures.some((structure) => uniqueControl(structure, options.afterSelection))) {
      unused.push(`afterSelection ${options.afterSelection.role} "${options.afterSelection.name}" matched no control`);
    }
    return unused;
  }
};

export const journeyMeshPlugin = playwrightExecutorPlugin({ policies: [nextcloudWebNavigation] });
