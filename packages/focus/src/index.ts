/**
 * Shared opaque check kind only — zero runtime coupling between `./extension` (UJG compile side)
 * and `./observer` (Playwright run side).
 */
export { focusRestoreCheckKind } from "./kind.js";
