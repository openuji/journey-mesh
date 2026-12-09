import { Registry, type UJGDocument } from "@journey-mesh/journey-path/registry";
import type { JourneySegment, TestRecord } from "@journey-mesh/run-record";

export type JourneyMapSelection = Readonly<{ view: string; segments: readonly JourneySegment[]; rootStartIds: string[] }>;

/**
 * Which journey-map views of a test can be drawn, and from which root entries, after phase exclusions.
 * A segment is drawn from the root journeys that contain the States its plan observes, so the selection
 * depends on the plan and the view only, never on how a model selected the segment. Uses the same registry
 * as the renderer; never derives topology from execution order. Problems are reported, never thrown: a
 * broken map is a reporting problem, not a test failure.
 */
export function selectJourneyMaps(test: Pick<TestRecord, "segments" | "views" | "plan">, excludedPhaseIds: readonly string[] = []): { maps: JourneyMapSelection[]; errors: string[] } {
  const byView = new Map<string, JourneySegment[]>();
  const errors: string[] = [];
  const maps: JourneyMapSelection[] = [];
  const excluded = new Set(excludedPhaseIds);
  for (const segment of test.segments ?? []) {
    if (!segment.view) continue;
    if (!test.views?.[segment.view]) {
      errors.push(`Journey map ${segment.view}: view is missing for segment ${segment.id}`);
      continue;
    }
    if (test.views[segment.view].format !== "journey-map") continue;
    byView.set(segment.view, [...(byView.get(segment.view) ?? []), segment]);
  }
  for (const [view, segments] of byView) {
    try {
      const document = test.views[view].document as UJGDocument;
      if (!document || (!document.journey && !document.journeyEntryIndex)) throw new Error("no root journey or JourneyEntryIndex; the view has no discoverable entries");
      const registry = new Registry(structuredClone(document));
      const starts = registry.getRootStartOptions();
      // The journey a root start opens: an indexed root composite's subjourney, or the journey owning a root entry.
      const rootJourney = new Map(starts.map((start) => {
        const state = registry.states.get(start.stateRef);
        return [start, state?.subjourney?.id ?? state?.journeyOwnerRef ?? ""];
      }));
      const roots = new Set(rootJourney.values());
      const visible = segments.flatMap((segment) => {
        const journeys = new Set(plannedStates(test.plan, segment).map((state) => rootJourneyOf(registry, roots, segment, state)));
        return starts.filter((start) => journeys.has(rootJourney.get(start)!) && !excluded.has(registry.getPhaseForState(start.stateRef)?.id ?? ""))
          .map((start) => ({ segment, start }));
      });
      if (visible.length) maps.push({ view, segments: [...new Set(visible.map(({ segment }) => segment))], rootStartIds: [...new Set(visible.map(({ start }) => start.id))] });
    } catch (error) {
      errors.push(`Journey map ${view}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { maps, errors };
}

/** The States a segment's plan observes. A segment without one cannot be placed on a map. */
function plannedStates(plan: TestRecord["plan"], segment: JourneySegment): string[] {
  const states = [...new Set(plan.operations.flatMap((operation) => operation.segment === segment.id && operation.kind === "state" ? [operation.state.id] : []))];
  if (!states.length) throw new Error(`segment ${segment.id} has no planned State`);
  return states;
}

/** The one root journey that contains a State: missing or several are explicit errors. */
function rootJourneyOf(registry: Registry, roots: ReadonlySet<string>, segment: JourneySegment, state: string): string {
  const enclosing: string[] = [];
  for (let journey = registry.states.get(state)?.journeyOwnerRef; journey && !enclosing.includes(journey); journey = registry.journeys.get(journey)?.parentJourneyRef) {
    enclosing.push(journey);
  }
  const owners = enclosing.filter((journey) => roots.has(journey));
  if (!owners.length) throw new Error(`segment ${segment.id}: State ${state} is in no journey with a discoverable entry`);
  if (owners.length > 1) throw new Error(`segment ${segment.id}: State ${state} is in several journeys with discoverable entries: ${owners.join(", ")}`);
  return owners[0];
}
