// EntryBinding: the application value that opens a JourneyEntry.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, modelOf, recordsOf, startToDone } from "../support/documents.js";

const bound = (binding: Record<string, unknown>) => documentOf(["graph", "entry-binding"], ...startToDone(), { id: "urn:opening", type: "EntryBinding", ...binding });

test("an EntryBinding becomes a record", async () => {
  const { entryBinding } = await modelOf(bound({ entry: "urn:entry", bindingValue: "application.start" }));
  assert.deepEqual(recordsOf(entryBinding.entryBindings), [{ id: "urn:opening", entry: "urn:entry", value: "application.start" }]);
});

test("an EntryBinding names one entry and one value", async () => {
  await invalid(bound({ bindingValue: "application.start" }), /urn:opening\.entry is required/);
  await invalid(bound({ entry: "urn:entry" }), /urn:opening\.bindingValue must be a string/);
  await invalid(bound({ entry: "urn:start", bindingValue: "application.start" }), /urn:start must reference JourneyEntry/);
});
