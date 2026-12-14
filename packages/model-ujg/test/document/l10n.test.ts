// Localization: copy by its purpose, and its text in each Locale.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, modelOf, recordsOf } from "../support/documents.js";

const copy = (...nodes: Record<string, unknown>[]) => documentOf(["l10n"],
  { id: "urn:en", type: "Locale", localeCode: "en" }, { id: "urn:save", type: "MessageMeta", defaultLocale: "urn:en" }, ...nodes
);

test("MessageMeta, Message and Locale become records", async () => {
  const { l10n } = await modelOf(copy({ id: "urn:save-en", type: "Message", messageMeta: "urn:save", locale: "urn:en", messageValue: "Save" }));
  assert.deepEqual(recordsOf(l10n.messageMetas), [{ id: "urn:save", defaultLocale: "urn:en" }]);
  assert.deepEqual(recordsOf(l10n.messages), [{ id: "urn:save-en", meta: "urn:save", locale: "urn:en", value: "Save" }]);
  assert.deepEqual(recordsOf(l10n.locales), [{ id: "urn:en", code: "en" }]);
});

test("a Message belongs to a MessageMeta", async () => {
  await invalid(copy({ id: "urn:save-en", type: "Message", messageMeta: "urn:en" }), /urn:en must reference MessageMeta/);
});
