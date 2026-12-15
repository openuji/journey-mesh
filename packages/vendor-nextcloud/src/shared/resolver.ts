import type {
  ClientBindingOptions, ClientTouchpointBinding, ClientUserBinding, TransitionValue, TransitionValueSource
} from "@journey-mesh/plugin/client";

/**
 * Nextcloud clients resolve bindings with the shared client helper (`@journey-mesh/plugin/client`);
 * these names keep the package's public binding types. Errors name the application as Nextcloud.
 */
export const application = "Nextcloud";
export type NextcloudTouchpointBinding = ClientTouchpointBinding;
export type NextcloudUserBinding = ClientUserBinding;
export type NextcloudTransitionValueSource = TransitionValueSource;
export type NextcloudTransitionValue = TransitionValue;
export type NextcloudResolverOptions<TEntry> = ClientBindingOptions<TEntry>;

/** Normalize an entry route for structural fingerprinting, dropping host/port from HTTP(S) URLs. */
export function structuralRoute(route: string): string {
  if (!/^https?:\/\//i.test(route)) return route;
  const { pathname, search, hash } = new URL(route);
  return `${pathname}${search}${hash}`;
}

export function structuralNativeEntries(
  entries: Readonly<Record<string, "application" | Readonly<{ kind: "deep-link"; route: string }>>>
): Record<string, "application" | { kind: "deep-link"; route: string }> {
  return Object.fromEntries(Object.entries(entries).map(([id, entry]) => [
    id, entry === "application" ? "application" : { kind: "deep-link", route: structuralRoute(entry.route) }
  ]));
}
