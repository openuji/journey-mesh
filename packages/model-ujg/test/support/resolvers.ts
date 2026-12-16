// Code resolvers for tests. They decide in code which legal path to propose, as a custom resolver does: code may name
// edges, configuration may not. Replay still checks every move they propose.
import type { CompileUjgJourneyPlanOptions } from "../../src/compile.js";
import {
  candidateRef, currentRequirements, fixtureMembers, frontierOf, memberPath, sessionId, type Candidate, type Configuration, type MemberSearch, type OpenRef, type ProposedStep, type ResolveInput, type Resolver, type SearchLimits,
  type SelectorDecision, type SemanticView, type SessionKey, type StepResolver
} from "../../src/extension.js";
import { observableLeaves } from "../../src/graph/invocation.js";
import type { StayRef } from "../../src/planner/resolver.js";

export type Opening = OpenRef & Readonly<{ session: SessionKey }>;

/** Names the current stay of an observable `leaf` in `session`. */
export const stayRef = (session: SessionKey, leaf: Readonly<{ id: string; vertex: string; vertexOccurrence: string }>): StayRef =>
  ({ session, occurrence: leaf.id, vertex: leaf.vertex, vertexOccurrence: leaf.vertexOccurrence });

/** The one active observable leaf stay matching `vertex` in `configuration`. */
export function stayFor(_kernel: unknown, configuration: Configuration, session: SessionKey, vertex: string, name = "path"): StayRef {
  const matches = observableLeaves(configuration).filter((leaf) => leaf.vertex === vertex);
  if (matches.length !== 1) throw new Error(`${name}: ${vertex} is observable ${matches.length} times`);
  return stayRef(session, matches[0]!);
}

/** The one candidate among `candidates` that takes `edge`. */
function soleCandidate(name: string, candidates: readonly Candidate[], edge: string): Candidate {
  const offered = candidates.filter((candidate) => candidate.edge === edge);
  if (offered.length !== 1) throw new Error(`${name}: ${edge} is offered ${offered.length} times`);
  return offered[0]!;
}

export type PathAction = string | Readonly<{ observe: string }>;

/** Opens `open` and performs each named edge or explicit `{ observe }` vertex in turn. */
export function edgePath(name: string, open: Opening, edges: readonly PathAction[]): Resolver {
  const resolver: Resolver = {
    name,
    resolve({ kernel }) {
      let configuration = kernel.open(open);
      const steps: ProposedStep[] = [{ open }];
      for (const action of edges) {
        if (typeof action !== "string") {
          steps.push({ observe: stayFor(kernel, configuration, open.session, action.observe, name) });
          continue;
        }
        const offered = soleCandidate(name, kernel.candidates(configuration), action);
        steps.push({ move: candidateRef(offered), session: open.session });
        configuration = kernel.apply(configuration, offered);
      }
      return [{ name, steps }];
    }
  };
  return Object.freeze(resolver);
}

/**
 * `edgePath` as a native step-level resolver: its cursor is the next action's index, and it reads each move off the
 * session the core keeps, so it applies nothing itself and knows no Scenario.
 */
export function edgeSteps(name: string, open: Opening, edges: readonly PathAction[]): StepResolver<number> {
  const decide = (view: SemanticView, index: number): SelectorDecision => {
    if (index === 0) return { kind: "enter", open };
    const action = edges[index - 1];
    if (action === undefined) return { kind: "complete" };
    const session = view.sessions.get(sessionId(open.session))!;
    if (typeof action !== "string") return { kind: "observe", stay: stayFor(view.kernel, session.configuration, open.session, action.observe, name) };
    return { kind: "move", session: open.session, candidate: candidateRef(soleCandidate(name, session.candidates, action)) };
  };
  return Object.freeze({
    name,
    start: () => Object.freeze({
      name,
      initialContext: () => 0,
      select: (_model: unknown, view: SemanticView, index: number) => ({ context: index + 1, decision: decide(view, index) })
    })
  });
}

/** Opens `open`, goes to each member its `members` option asks for, and stops there, or where it lacks the information to go on. It knows no Scenario. */
export function memberVisitor(open: Opening, limits: SearchLimits = { maxDepth: 64, maxConfigurations: 512 }): Resolver {
  const name = "member-visitor";
  return Object.freeze({
    name,
    resolve({ model, kernel, options }: ResolveInput) {
      const requirements = fixtureMembers(model, `Resolver ${name} members`, options?.members);
      const search: MemberSearch<Readonly<{ configuration: Configuration }>> = {
        within: "the session", limits, moves: ({ configuration }) => kernel.permittedMoves(configuration), take: ({ configuration }, move) => ({ configuration: kernel.apply(configuration, move) })
      };
      const steps: ProposedStep[] = [{ open }];
      let point = { configuration: kernel.open(open) };
      for (;;) {
        const missing = frontierOf(model, kernel, point.configuration, requirements);
        if (missing) return [{ name, steps, frontier: { session: open.session, ...missing } }];
        const pending = currentRequirements(model, kernel.representation.recognition, point.configuration, requirements).find((item) => !item.satisfied);
        if (!pending) return [{ name, steps }];
        for (const move of memberPath(point, pending, search)) {
          steps.push({ move: candidateRef(move), session: open.session });
          point = search.take(point, move);
        }
      }
    }
  });
}

/** Compile options that select an `edgePath` resolver injected under the name `path`. */
export const followEdges = (open: Opening, edges: readonly PathAction[]): CompileUjgJourneyPlanOptions =>
  ({ resolver: { use: "path" }, resolvers: { path: edgePath("path", open, edges) } });

/** Shared semantic selection inputs for reference executable fixtures. */
export const dialogSelect = [{ command: "urn:command:share" }, { command: "urn:command:close" }] as const;
export const websiteSelect = [{ command: "urn:command:open-category" }, { command: "urn:command:submit" }] as const;

/** Compile options running the built-in Scenario selector with explicit semantic `select`. */
export const withSelect = (select: readonly Readonly<Record<string, unknown>>[]): CompileUjgJourneyPlanOptions =>
  ({ resolver: { use: "scenario", options: { select } } });

/** The session and entry of `header.yamlld` and `website.yamlld`. */
export const headerPage: Opening = { entry: "urn:entry:page", session: { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:web" } };
export const website: Opening = { entry: "urn:entry:website", session: { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" } };
