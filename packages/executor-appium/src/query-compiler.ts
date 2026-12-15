import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/runner";

/** How a native accessibility tree exposes roles, names and features as XPath attributes. */
export type NativeQueryVocabulary = Readonly<{
  /** Names the executor in refusals, e.g. `Appium iOS`. */
  label: string;
  /** Names the platform's constraints and bindings in refusals, e.g. `iOS`. */
  nativeLabel: string;
  /** The attribute that holds an element's native class. */
  roleAttribute: string;
  /** The model role identifiers the platform supports, each with the native classes it matches. */
  roles: Readonly<Record<string, readonly string[]>>;
  /** Attributes any one of which may carry the accessible name. */
  nameAttributes: readonly string[];
  /** AccessibleFeature names matched as the attribute of the same name. */
  features: readonly string[];
  /** Features whose value must be `true` or `false`. */
  booleanFeatures: readonly string[];
  /** The attribute that is `true` on a visible element. */
  visibleAttribute: string;
}>;

export type NativeQueryCompiler = Readonly<{
  locatorQuery(locator: ResolvedAccessibleLocator, options?: Readonly<{ requireVisible?: boolean }>): string;
  observationQuery(bindings: readonly ResolvedObservationBinding[]): string;
}>;

export function xpathLiteral(value: string): string {
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  return `concat(${value.split("'").map((part) => `'${part}'`).join(', "\'", ')})`;
}

/** Pure XPath compilation over a platform vocabulary: conjunction within bindings, union across bindings. */
export function nativeQueryCompiler(vocabulary: NativeQueryVocabulary): NativeQueryCompiler {
  const { label, nativeLabel, roleAttribute, roles, nameAttributes, features, booleanFeatures, visibleAttribute } = vocabulary;
  const visible = ` and @${visibleAttribute}='true'`;

  const attribute = (feature: ResolvedAccessibleLocator["features"][number]): readonly string[] => {
    // The execution model uses '*' for an unbound constraint, not a literal match.
    if (feature.value === "*") return [];
    if (!features.includes(feature.name)) throw new Error(`${label} does not support AccessibleFeature ${feature.name}`);
    if (booleanFeatures.includes(feature.name) && !["true", "false"].includes(feature.value)) {
      throw new Error(`${label} requires a boolean value for ${feature.name}`);
    }
    return [`@${feature.name}=${xpathLiteral(feature.value)}`];
  };

  const predicates = (locator: ResolvedAccessibleLocator): readonly string[] => {
    if (locator.extensions !== undefined) throw new Error(`${label} does not support CustomLocator extensions on ${locator.id}`);
    if (locator.accessibleDescription !== undefined) throw new Error(`${label} does not support accessibleDescription on ${locator.id}`);
    const classes = locator.role === undefined ? undefined : roles[locator.role];
    if (locator.role !== undefined && !classes) throw new Error(`${label} does not support role ${locator.role} on ${locator.id}`);
    const role = classes ? [`(${classes.map((name) => `@${roleAttribute}=${xpathLiteral(name)}`).join(" or ")})`] : [];
    const accessibleName = locator.accessibleName;
    const name = accessibleName === undefined ? [] : [`(${nameAttributes.map((name) => `@${name}=${xpathLiteral(accessibleName)}`).join(" or ")})`];
    const attributes = locator.features.flatMap(attribute);
    if (role.length + name.length + attributes.length === 0) throw new Error(`AccessibleLocator ${locator.id} has no executable ${nativeLabel} constraints`);
    return [...role, ...name, ...attributes];
  };

  const locatorConditions = (locator: ResolvedAccessibleLocator, precedingScope = ""): string => {
    // A context's own contexts must resolve inside the scope established before it.
    const scope = locator.contexts.reduce((ancestor, context) => `ancestor::*[${locatorConditions(context, ancestor)}]`, precedingScope);
    return [...predicates(locator), ...(scope ? [scope] : [])].join(" and ");
  };

  return Object.freeze({
    locatorQuery: (locator, options = {}) => `//*[${locatorConditions(locator)}${options.requireVisible === false ? "" : visible}]`,
    observationQuery(bindings) {
      if (bindings.length === 0) throw new Error(`Expected at least one ${nativeLabel} ObservationBinding`);
      return bindings.map((binding) => {
        if (binding.surfaceInstanceResolver && binding.surfaceInstanceResolver.instanceKeyFeature.value !== "*") {
          throw new Error(`${label} does not support SurfaceInstanceResolver ${binding.surfaceInstanceResolver.id}`);
        }
        if (binding.locators.length === 0) throw new Error(`ObservationBinding ${binding.id} must define a locator`);
        return `//*[${binding.locators.map((locator) => `(${locatorConditions(locator)})`).join(" and ")}${visible}]`;
      }).join(" | ");
    }
  });
}
