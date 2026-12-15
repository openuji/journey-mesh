// Code resolvers for tests. They decide in code which legal path to propose, as a custom resolver does: code may name
// edges, configuration may not. Replay still checks every move they propose.
import type { CompileUjgJourneyPlanOptions } from "../../src/compile.js";
import {
  candidateRef, currentRequirements, fixtureMembers, frontierOf, memberPath, type Configuration, type MemberSearch, type OpenRef, type ProposedStep, type ResolveInput, type Resolver, type SearchLimits, type SessionKey
} from "../../src/extension.js";

export type Opening = OpenRef & Readonly<{ session: SessionKey }>;

/** Opens `open` and takes each named edge in turn, as the one current candidate with that edge. */
export function edgePath(name: string, open: Opening, edges: readonly string[]): Resolver {
  const resolver: Resolver = {
    name,
    resolve({ kernel }) {
      let configuration = kernel.open(open);
      const steps: ProposedStep[] = [{ open }];
      for (const edge of edges) {
        const offered = kernel.candidates(configuration).filter((candidate) => candidate.edge === edge);
        if (offered.length !== 1) throw new Error(`${name}: ${edge} is offered ${offered.length} times`);
        steps.push({ move: candidateRef(offered[0]), session: open.session });
        configuration = kernel.apply(configuration, offered[0]);
      }
      return [{ name, steps }];
    }
  };
  return Object.freeze(resolver);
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
export const followEdges = (open: Opening, edges: readonly string[]): CompileUjgJourneyPlanOptions =>
  ({ resolver: { use: "path" }, resolvers: { path: edgePath("path", open, edges) } });

/** The session and entry of `header.yamlld` and `website.yamlld`. */
export const headerPage: Opening = { entry: "urn:entry:page", session: { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:web" } };
export const website: Opening = { entry: "urn:entry:website", session: { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" } };
