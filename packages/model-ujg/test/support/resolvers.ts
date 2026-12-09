// Code resolvers for tests. They decide in code which legal path to propose, as a custom resolver does: what is not
// configuration (D15) may name edges. Replay still checks every move they propose.
import type { CompileUjgJourneyPlanOptions } from "../../src/document.js";
import { candidateRef, type OpenRef, type ProposedStep, type Resolver, type SessionKey } from "../../src/extension.js";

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

/** Compile options that select an `edgePath` resolver injected under the name `path`. */
export const followEdges = (open: Opening, edges: readonly string[]): CompileUjgJourneyPlanOptions =>
  ({ resolver: { use: "path" }, resolvers: { path: edgePath("path", open, edges) } });

/** The session and entry of `header.yamlld` and `website.yamlld`. */
export const headerPage: Opening = { entry: "urn:entry:page", session: { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:web" } };
export const website: Opening = { entry: "urn:entry:website", session: { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" } };
