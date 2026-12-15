import assert from "node:assert/strict";
import test from "node:test";
import { swipeDownMoveKindId, touchInputModalityId } from "@journey-mesh/execution-model";
import { parseNativeScreen, touchTapInputModalityId } from "@journey-mesh/executor-appium";
import { iosVocabulary } from "@journey-mesh/executor-appium/ios";
// @ts-expect-error -- plain ESM executor policy plugin loaded directly by Node without emitted declarations.
import { nextcloudIosNavigation } from "../policies/ios.mjs";

function makeScreen(traitsAttr: string, listCount = 1) {
  const lists = Array.from({ length: listCount }, () =>
    `<XCUIElementTypeCollectionView type="XCUIElementTypeCollectionView" name="NCCollectionViewCommon" visible="false" enabled="true" hittable="false"/>`
  ).join("\n    ");
  return parseNativeScreen(`<?xml version="1.0" encoding="UTF-8"?>
<AppiumAUT>
  <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true">
    ${lists}
    <XCUIElementTypeButton type="XCUIElementTypeButton" label="Notifications" name="Notifications" visible="true" enabled="true" hittable="true"/>
    <XCUIElementTypeTabBar type="XCUIElementTypeTabBar" name="Tab Bar" visible="true">
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Files" name="Files"${traitsAttr} visible="true" enabled="true" hittable="true"/>
    </XCUIElementTypeTabBar>
  </XCUIElementTypeApplication>
</AppiumAUT>`, iosVocabulary, "ios");
}

const byName = (screen: ReturnType<typeof makeScreen>, name: string) => screen.nodes.find((n) => n.name === name)!;

test("nextcloud-ios distinguishes already-selected Files tab refresh from ordinary inactive tab activation, leaving unknown intent unknown", () => {
  assert.throws(() => nextcloudIosNavigation.parse({ gestures: {} }), /gestures|unknown/i);

  // Active Files tab (WebDriverAgent traits "Button, Selected") + unique list -> pull-to-refresh swipe-down on NCCollectionViewCommon.
  const active = makeScreen(' traits="Button, Selected"', 1);
  const refresh = nextcloudIosNavigation.canonical({
    platform: "ios", modality: touchInputModalityId, target: byName(active, "Files"), screen: active, supportedMoveKinds: [swipeDownMoveKindId]
  }, {});
  assert.ok("steps" in refresh);
  assert.equal(refresh.steps.length, 1);
  assert.equal(refresh.steps[0].kind, "move");
  assert.equal(refresh.steps[0].moveKindId, swipeDownMoveKindId);
  assert.equal(refresh.steps[0].to.attributes.name, "NCCollectionViewCommon");

  // Inactive Files tab (traits "Button") -> ordinary tab activation even when NCCollectionViewCommon is present.
  const inactive = makeScreen(' traits="Button"', 1);
  const switchTab = nextcloudIosNavigation.canonical({
    platform: "ios", modality: touchInputModalityId, target: byName(inactive, "Files"), screen: inactive, supportedMoveKinds: [swipeDownMoveKindId]
  }, {});
  assert.ok("steps" in switchTab);
  assert.equal(switchTab.steps[0].kind, "activation");
  assert.equal(switchTab.steps[0].on.key, byName(inactive, "Files").key);

  // No traits reported -> refuses to guess between refresh and tab activation.
  const ambiguous = makeScreen("", 1);
  const unknownSelected = nextcloudIosNavigation.canonical({
    platform: "ios", modality: touchInputModalityId, target: byName(ambiguous, "Files"), screen: ambiguous, supportedMoveKinds: [swipeDownMoveKindId]
  }, {});
  assert.ok("unknown" in unknownSelected);
  assert.match(unknownSelected.unknown, /selected state/);

  // Active Files tab with 0 or 2 lists -> unknown.
  for (const count of [0, 2]) {
    const screen = makeScreen(' traits="Button, Selected"', count);
    const res = nextcloudIosNavigation.canonical({
      platform: "ios", modality: touchInputModalityId, target: byName(screen, "Files"), screen, supportedMoveKinds: [swipeDownMoveKindId]
    }, {});
    assert.ok("unknown" in res, `expected unknown for ${count} lists`);
  }

  // Active Files tab under touch-tap -> unknown (requires swipe-down through touch).
  const wrongModality = nextcloudIosNavigation.canonical({
    platform: "ios", modality: touchTapInputModalityId, target: byName(active, "Files"), screen: active, supportedMoveKinds: [swipeDownMoveKindId]
  }, {});
  assert.ok("unknown" in wrongModality);

  // Non-Files button -> ordinary activation via touch-navigation.
  const other = nextcloudIosNavigation.canonical({
    platform: "ios", modality: touchInputModalityId, target: byName(active, "Notifications"), screen: active, supportedMoveKinds: [swipeDownMoveKindId]
  }, {});
  assert.ok("steps" in other);
  assert.equal(other.steps[0].kind, "activation");
});
