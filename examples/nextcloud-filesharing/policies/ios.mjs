import { keyboardTextEntryInputModalityId, swipeDownMoveKindId, touchInputModalityId } from "@journey-mesh/execution-model";
import { noOptions } from "@journey-mesh/plugin";
import { appiumIosExecutorPlugin, describeNativeNode, touchNavigationPolicy } from "@journey-mesh/executor-appium/ios/plugin";

function inTabBar(screen, node) {
  for (let current = node.parentKey ? screen.byKey.get(node.parentKey) : undefined; current; current = current.parentKey ? screen.byKey.get(current.parentKey) : undefined) {
    if (current.roles.includes("navigation") && current.attributes.name === "Tab Bar") return true;
  }
  return false;
}

/**
 * Nextcloud iOS interaction policy extending `touch-navigation` with one structural rule:
 * activating an inactive Files tab (`selected="false"`) taps the tab to switch views, whereas
 * targeting the already-selected Files tab (`selected="true"`) pulls down (`swipe-down`) on the
 * unique `NCCollectionViewCommon` files list without altering authored ObservationBindings.
 * When `selected` is absent or the target list is missing/ambiguous, intent stays unknown.
 */
export const nextcloudIosNavigation = Object.freeze({
  name: "nextcloud-ios",
  version: "1",
  parse(raw) {
    noOptions(raw);
    return Object.freeze({});
  },
  canonical(context) {
    const { modality, target, screen, supportedMoveKinds } = context;
    const isFilesTab = target.roles.includes("button") && target.name === "Files" && inTabBar(screen, target);
    if (!isFilesTab || modality === keyboardTextEntryInputModalityId) {
      return touchNavigationPolicy.canonical(context, {});
    }
    const selected = target.attributes.selected;
    if (selected === "false") return touchNavigationPolicy.canonical(context, {});
    if (selected !== "true") {
      return { unknown: "Files tab does not expose a selected state, so pull-to-refresh cannot be distinguished from ordinary tab activation" };
    }
    if (modality !== touchInputModalityId || !supportedMoveKinds.includes(swipeDownMoveKindId)) {
      return { unknown: `refreshing the already-selected Files tab requires ${swipeDownMoveKindId} through ${touchInputModalityId}` };
    }
    const lists = screen.nodes.filter((node) => node.roles.includes("list") && node.attributes.name === "NCCollectionViewCommon");
    if (lists.length !== 1) {
      return { unknown: `Files tab is already selected, but expected 1 NCCollectionViewCommon list to pull to refresh and found ${lists.length}` };
    }
    return {
      steps: [{ kind: "move", moveKindId: swipeDownMoveKindId, to: lists[0] }],
      expectedStart: describeNativeNode(lists[0])
    };
  }
});

export const journeyMeshPlugin = appiumIosExecutorPlugin({ policies: [nextcloudIosNavigation] });
