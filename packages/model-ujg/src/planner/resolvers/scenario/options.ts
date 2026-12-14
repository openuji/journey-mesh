import { unsupported } from "../../../errors.js";
import type { UjgModel } from "../../../model/model.js";
import { isAbsoluteIri } from "../../conditions.js";
import type { MemberRequirement } from "../../members.js";

/** Resolver-owned fixture objectives; the host treats the options as opaque structured data. */
export function scenarioMemberOptions(model: UjgModel, options: Readonly<Record<string, unknown>> = {}): readonly MemberRequirement[] {
  for (const key of Object.keys(options)) if (key !== "members") unsupported(`Resolver scenario has no option ${key}`);
  if (options.members === undefined) return [];
  const members = options.members;
  if (!members || typeof members !== "object" || Array.isArray(members)) unsupported("Resolver scenario options.members must map StateCollection IRIs to locator IRIs");
  return Object.entries(members).map(([collection, locator]) => {
    if (!isAbsoluteIri(collection) || !model.graph.stateCollections.has(collection)) unsupported(`Resolver scenario members: unknown StateCollection ${collection}`);
    if (!isAbsoluteIri(locator) || !model.observability.locators.has(locator)) unsupported(`Resolver scenario members: unknown locator ${String(locator)}`);
    return { id: collection, collection, locators: [locator] };
  });
}
