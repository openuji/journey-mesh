/**
 * The observation contract of the Playwright executor: what its executor observers receive, the
 * contract they declare, and pure helpers they need. Observers import the executor only through this
 * entry. It loads no browser runtime; `playwright` appears in types only.
 */
export type * from "./observers/contracts.js";
export type { PlaywrightObservationPage, PlaywrightObservationLocator, PlaywrightTargetFocusStatus } from "./observers/capabilities.js";
export { withTrustedPlaywrightAudit } from "./observers/capabilities.js";
export { deepActiveElement, describeElement, describeFocusedObject, elementContainsNode, focusedObject } from "./focus.js";
export { playwrightObservationContract } from "./observation-contract.js";
export { playwrightExecutorName } from "./name.js";
export { toPlaywrightObservationLocator } from "./locators.js";
