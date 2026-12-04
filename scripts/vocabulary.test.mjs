import assert from "node:assert/strict";
import test from "node:test";
import { vocabularyViolations } from "./vocabulary.mjs";

test("vocabulary rejects execution names, labels and CSS selectors", () => {
  const found = vocabularyViolations('JourneyProfile profileId;\n"Profiles"; .profile-switch {}\nJourneyVariant variantId', "apps/example/src/ui.tsx");
  assert.deepEqual(found, [
    { line: 1, token: "JourneyProfile" }, { line: 1, token: "profileId" },
    { line: 2, token: "Profiles" }, { line: 2, token: "profile" },
    { line: 3, token: "JourneyVariant" }, { line: 3, token: "variantId" }
  ]);
});

test("vocabulary preserves UJG names and Android hardware names", () => {
  const allowed = ["InputModalityProfile", "inputModalityProfiles", "requiredInputModalityProfileRefs",
    "ResolvedInputModalityProfile", "resolveInputModalityProfile", "inputModalityProfileId", "deviceProfile", "parseDeviceProfile",
    "invariant", "invariants", "assertInvariant", "JourneyInputMode", "inputModeId"];
  assert.deepEqual(vocabularyViolations(allowed.join(" "), "packages/example/src/model.ts"), []);
});

test("migration exemptions are exact literals at specific boundaries", () => {
  const file = "packages/journey-host/src/config/schema.ts";
  assert.deepEqual(vocabularyViolations('renamed(raw, { "profiles": "modalitySelectors" });', file), []);
  assert.deepEqual(vocabularyViolations('const profiles = "profiles";', file), [{ line: 1, token: "profiles" }]);
  assert.equal(vocabularyViolations('"profiles"', "apps/example/src/ui.tsx").length, 1);
  assert.equal(vocabularyViolations('"Unknown profile"', file).length, 1);
});
