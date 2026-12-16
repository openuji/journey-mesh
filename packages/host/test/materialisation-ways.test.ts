import assert from "node:assert/strict";
import test from "node:test";
import { waysOf, type MaterialisedInputMode, type MaterialisedOperation } from "../src/materialisation/record.js";

const performed = (operation: string, canonical?: string, ...fallbacks: string[]): MaterialisedOperation =>
  ({ operation, ...(canonical ? { canonical } : {}), fallbacks, expectedStart: "", actualPosition: "", result: { kind: "performed" } });
const mode = (id: string, ...operations: MaterialisedOperation[]): MaterialisedInputMode => ({ id, fingerprints: [], operations });

test("a journey item performs the ways of its own operations, in any input mode and once each", () => {
  const record = {
    path: [{ journey: "alice", operations: ["alice/open", "alice/send"] }, { journey: "bob", operations: ["bob/open"] }],
    inputModes: [
      mode("touch", performed("alice/open", "keyboard", "pointer"), performed("alice/send"), performed("bob/open", "tap")),
      mode("keyboard-only", performed("alice/open", "keyboard", "pointer-start"), performed("bob/open", "tap", "tap-again"))
    ]
  };
  assert.deepEqual(waysOf("alice", record), ["keyboard", "pointer", "pointer-start"]);
  assert.deepEqual(waysOf("bob", record), ["tap", "tap-again"], "the way two input modes share is one way");
  assert.deepEqual(waysOf("carol", record), [], "a journey item that performs nothing takes no way");
});
