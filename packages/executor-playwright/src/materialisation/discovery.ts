import type { Page } from "playwright";
import { nextItemMoveKindId, nextStopMoveKindId, previousItemMoveKindId, previousStopMoveKindId } from "@journey-mesh/execution-model";
import { withObservation, type PlaywrightAttempt } from "../attempt.js";
import { PlaywrightFocus } from "../focus.js";
import type { PlaywrightKeyboard } from "../keyboard.js";
import type { RecognizedObject, RecognizedWidget } from "./policy.js";
import type { PlaywrightRecognition } from "./recognition.js";
import { describeObject } from "./structure.js";

/**
 * Looks for the moves that lead to an object after its intended way failed. This is the only part of the
 * materialisation that explores with keys, and what it finds is never more than a fallback. Every walk is
 * bounded and goes back to where it started, and nothing is found when the application may have changed.
 */

/** The session a provider works in: the page of an operation, and the settings it is performed with. */
export type PlaywrightLivePage = Readonly<{ page: Page; keyboard: PlaywrightKeyboard; timeoutMs: number; signal?: AbortSignal }>;

export type MoveSearch = Readonly<{
  live: PlaywrightLivePage;
  recognition: PlaywrightRecognition;
  from: RecognizedObject;
  to: RecognizedObject;
  /** The widget that `to` is an item of. */
  widget?: RecognizedWidget;
  /** Typed text goes to the element with DOM focus (`dom`); a key acts on the object the user is at (`object`). */
  focus: "object" | "dom";
}>;

const opposite: Readonly<Record<string, string>> = {
  [nextStopMoveKindId]: previousStopMoveKindId, [previousStopMoveKindId]: nextStopMoveKindId,
  [nextItemMoveKindId]: previousItemMoveKindId, [previousItemMoveKindId]: nextItemMoveKindId
};
const maxStops = 150, maxItems = 30;
/** The pause after each key, so that the page can react. */
const settleMs = 100;

type Reached = (key: string | undefined) => boolean;
type Leg = Readonly<{ kind: string; max: number; reached: Reached }>;
type Walk = Readonly<{ moves: readonly string[]; arrived: boolean }>;

export async function searchMoves(search: MoveSearch): Promise<Readonly<{ moves: readonly string[] }> | Readonly<{ none: string }>> {
  return withObservation(search.live.page, async ({ send, observed }) => {
    const explorer = new Explorer(search, send);
    for (const route of routesTo(search)) {
      const { moves, arrived } = await explorer.follow(route);
      if (!await explorer.retrace(moves)) return { none: `focus did not come back to ${describeObject(search.from)}` };
      const attempt = await observed();
      if (attempt.kind === "uncertain") return { none: `the application may have changed: ${attempt.reason}` };
      if (arrived) return { moves };
    }
    return { none: `no moves from ${describeObject(search.from)} lead to ${describeObject(search.to)}` };
  });
}

/** Item by item inside its widget first, then as a stop of its own. */
function routesTo({ to, widget }: MoveSearch): readonly (readonly Leg[])[] {
  const reached: Reached = (key) => key === to.key;
  const direct = [nextStopMoveKindId, previousStopMoveKindId].map((kind) => [{ kind, max: maxStops, reached }]);
  if (!widget) return direct;
  const inside = new Set<string | undefined>([widget.container.key, ...widget.items.map(({ key }) => key), ...(widget.owner ? [widget.owner] : [])]);
  const enter: Leg = { kind: nextStopMoveKindId, max: maxStops, reached: (key) => inside.has(key) };
  return [...[nextItemMoveKindId, previousItemMoveKindId].map((kind) => [enter, { kind, max: maxItems, reached }]), ...direct];
}

class Explorer {
  private readonly focus: PlaywrightFocus;

  constructor(private readonly search: MoveSearch, private readonly send: PlaywrightAttempt["send"]) {
    this.focus = new PlaywrightFocus(search.live.page);
  }

  async follow(route: readonly Leg[]): Promise<Walk> {
    const moves: string[] = [];
    let at = await this.position();
    for (const { kind, max, reached } of route) {
      const passed = new Set([at]);
      for (let count = 0; !reached(at); count++) {
        const before = at;
        if (count === max || !await this.press(kind)) return { moves, arrived: false };
        at = await this.position();
        if (at === before) return { moves, arrived: false };
        moves.push(kind);
        // Once around: the walk is back where it started, so there is nothing to retrace.
        if (at === this.search.from.key) return { moves: [], arrived: false };
        // Or around without the start, which is then no stop itself.
        if (passed.has(at)) return { moves, arrived: false };
        passed.add(at);
      }
    }
    return { moves, arrived: true };
  }

  async retrace(moves: readonly string[]): Promise<boolean> {
    for (const kind of [...moves].reverse()) if (!await this.press(opposite[kind]!)) return false;
    return await this.position() === this.search.from.key;
  }

  private position(): Promise<string | undefined> {
    return this.search.recognition.focusedKey(this.search.focus);
  }

  /** Whether the keyboard has a key for the move at the focused object. */
  private async press(kind: string): Promise<boolean> {
    const { page, keyboard, signal } = this.search.live;
    signal?.throwIfAborted();
    const binding = keyboard.moves[kind];
    const key = binding && await this.focus.keyHere(binding);
    if (!key) return false;
    await this.send("move", () => page.keyboard.press(key));
    await page.waitForTimeout(settleMs);
    return true;
  }
}
