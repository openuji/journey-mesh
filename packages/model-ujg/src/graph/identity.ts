// Search identity preserves Graph and concrete configuration relationships while ignoring allocation counters.
import { journeyPath, type Configuration } from "./configuration.js";
import { unsupported } from "../errors.js";
import { memberKey, scopeKey, scopeOf } from "./concrete.js";

export function configurationKey(configuration: Configuration): string {
  const paths = new Set<string>();
  const journeys = [...configuration.journeys.values()].map((item) => {
    const path = scopeKey(scopeOf(configuration, item));
    if (paths.has(path)) unsupported(`Journey path ${journeyPath(configuration, item.id)} is current twice; the search cannot tell its occurrences apart`);
    paths.add(path);
    return [path, item.vertex, item.entry, item.status, item.invokedFrom?.edge ?? null, memberKey(item.member)];
  });
  const composites = [...configuration.composites.values()].map((item) => [item.parentJourney === undefined ? null : journeyPath(configuration, item.parentJourney), item.composite]);
  return JSON.stringify({ journeys: journeys.map((item) => JSON.stringify(item)).sort(), composites: composites.map((item) => JSON.stringify(item)).sort() });
}
