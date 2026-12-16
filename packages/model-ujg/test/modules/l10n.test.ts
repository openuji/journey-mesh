// Localization: the text of a Message, and of a MessageMeta in its default Locale.
import assert from "node:assert/strict";
import test from "node:test";

import { resolveMessage, type LocalizationModel } from "../../src/modules/l10n.js";
import { byId } from "../support/records.js";

const copy: LocalizationModel = {
  locales: byId({ id: "en", code: "en" }, { id: "de", code: "de" }),
  messageMetas: byId({ id: "greeting", defaultLocale: "en" }, { id: "farewell", defaultLocale: "de" }, { id: "open" }, { id: "elsewhere", defaultLocale: "fr" }, { id: "silent", defaultLocale: "en" }),
  messages: byId<{ id: string; meta?: string; locale?: string; value?: string }>(
    { id: "greeting-de", meta: "greeting", locale: "de", value: "Hallo" }, { id: "greeting-en", meta: "greeting", locale: "en", value: "Hello" },
    { id: "farewell-en", meta: "farewell", locale: "en", value: "Bye" }, { id: "plain", value: "Save" }, { id: "silent-en", meta: "silent", locale: "en" }
  )
};

test("a Message has its own text, a MessageMeta that of its default Locale, and no reference no text", () => {
  assert.deepEqual(["plain", "greeting-de", "greeting", undefined].map((id) => resolveMessage(copy, id)), ["Save", "Hallo", "Hello", undefined]);
});

test("missing copy is named, never replaced by that of another Locale", () => {
  for (const [id, message] of [
    ["farewell", /Expected one Message for farewell and de, found 0/], ["open", /Missing open\.defaultLocale/], ["elsewhere", /Expected fr to be Locale/],
    ["silent", /Missing silent-en\.messageValue/], ["silent-en", /Missing silent-en\.messageValue/], ["en", /Expected en to be MessageMeta or Message/]
  ] as const) assert.throws(() => resolveMessage(copy, id), message, id);
});
