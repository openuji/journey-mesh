// EntryBinding: which bindings open a JourneyEntry.
import assert from "node:assert/strict";
import test from "node:test";

import { entryBindingsOf } from "../../src/modules/entry-binding.js";
import { byId } from "../support/records.js";

test("an entry is opened by every binding that names it, in the order they are declared", () => {
  const entryBindings = byId({ id: "by-path", entry: "home", value: "/" }, { id: "by-menu", entry: "menu", value: "/#menu" }, { id: "by-name", entry: "home", value: "/home" });
  assert.deepEqual(["home", "menu", "dialog"].map((entry) => entryBindingsOf({ entryBindings }, entry).map(({ id }) => id)), [["by-path", "by-name"], ["by-menu"], []]);
});
