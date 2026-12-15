import assert from "node:assert/strict";
import test from "node:test";
import { keyboardInputModalityId, nextStopMoveKindId, previousStopMoveKindId } from "@journey-mesh/execution-model";
// @ts-expect-error -- plain ESM executor policy plugin loaded directly by Node without emitted declarations.
import { nextcloudWebNavigation } from "../policies/web.mjs";

const obj = (key: string, role: string, name: string, focus: "stop" | "missing" | "none" = "stop") => ({ key, role, name, focus });
const surface = (...objects: ReturnType<typeof obj>[]) => ({
  surfaces: [{
    container: obj("doc", "document", "", "none"),
    stops: objects.map((object) => ({ kind: "object" as const, object })),
    openers: []
  }]
});

test("nextcloud-web wraps backwards from document start when target is near the end, and walks forward near the start", () => {
  const options = nextcloudWebNavigation.parse({ wrapFromDocument: true });
  const a = obj("a", "button", "A"), b = obj("b", "button", "B"), c = obj("c", "button", "C"), d = obj("d", "button", "D"), e = obj("e", "button", "E");
  const structure = surface(a, b, c, d, e);

  const nearEnd = nextcloudWebNavigation.canonical({ modality: keyboardInputModalityId, target: d, start: { at: "document" }, structure }, options);
  assert.ok(!("unknown" in nearEnd));
  assert.deepEqual(nearEnd.steps.map((s: { kind: string; moveKindId?: string }) => s.moveKindId ?? s.kind), [previousStopMoveKindId, previousStopMoveKindId, "activation"]);

  const nearStart = nextcloudWebNavigation.canonical({ modality: keyboardInputModalityId, target: b, start: { at: "document" }, structure }, options);
  assert.ok(!("unknown" in nearStart));
  assert.deepEqual(nearStart.steps.map((s: { kind: string; moveKindId?: string }) => s.moveKindId ?? s.kind), [nextStopMoveKindId, nextStopMoveKindId, "activation"]);
});

test("nextcloud-web tracks entry focus, combobox active option, Share Permissions focus, and document focus after row-removing buttons", () => {
  const options = nextcloudWebNavigation.parse({
    entryFocus: { role: "textbox", name: "Account name or email" },
    comboboxActiveFirstOption: true,
    afterSelection: { role: "radio", name: "Allow editing" },
    afterRemovedButton: "document"
  });
  const acct = obj("acct", "textbox", "Account name or email");
  assert.deepEqual(nextcloudWebNavigation.startAfter({ kind: "entry" }, surface(acct), options), { at: "object", object: acct });

  const combo = obj("combo", "combobox", "Enter external recipients");
  const opt = obj("opt", "option", "Bob", "missing");
  const withPopup = {
    surfaces: [{
      container: obj("doc", "document", "", "none"),
      stops: [
        { kind: "object" as const, object: combo },
        { kind: "widget" as const, container: obj("lb", "listbox", "Options", "none"), items: [opt], owner: combo.key, openers: [] }
      ],
      openers: []
    }]
  };
  assert.deepEqual(nextcloudWebNavigation.startAfter({ kind: "movement", target: combo, before: surface(combo) }, withPopup, options), { at: "object", object: opt });

  const radio = obj("rad", "radio", "Allow editing");
  const afterOpt = nextcloudWebNavigation.startAfter({ kind: "movement", target: opt, before: surface(opt) }, surface(radio), options);
  assert.deepEqual(afterOpt, { at: "object", object: radio });

  const accept = obj("acc", "button", "Accept share");
  const shares = obj("sh", "link", "Shares");
  const afterAccept = nextcloudWebNavigation.startAfter({ kind: "movement", target: accept, before: surface(accept, shares) }, surface(shares), options);
  assert.deepEqual(afterAccept, { at: "document" });

  assert.equal(nextcloudWebNavigation.unusedOptions(options, [surface(shares)]).length, 2, "reports unmatched entryFocus and afterSelection");
  assert.deepEqual(nextcloudWebNavigation.unusedOptions(options, [surface(acct), surface(radio)]), []);
});
