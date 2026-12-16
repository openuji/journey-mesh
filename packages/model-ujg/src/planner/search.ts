// Resolver-neutral breadth-first exploration. A resolver chooses which moves to visit and when a path meets its objective.
type Node<S, M> = Readonly<{ state: S; depth: number; parent?: { node: Node<S, M>; move: M } }>;
export type SearchLimit = "depth" | "configurations";
/** `maxDepth` counts the moves of a path; `maxConfigurations` counts distinct visited keys, the start included. */
export type SearchLimits = Readonly<{ maxDepth: number; maxConfigurations: number }>;

/** Every state within the limits, nearest first. `visit` adds a state unless it is known, or returns the limit that keeps it out. */
export function* breadthFirst<S, M>(start: S, keyOf: (state: S) => string, { maxDepth, maxConfigurations }: SearchLimits) {
  const queue: Node<S, M>[] = [{ state: start, depth: 0 }];
  const visited = new Set([keyOf(start)]);
  for (const node of queue) yield {
    state: node.state,
    path(): M[] {
      const moves: M[] = [];
      for (let link = node.parent; link; link = link.node.parent) moves.push(link.move);
      return moves.reverse();
    },
    visit(move: M, state: S): SearchLimit | undefined {
      const key = keyOf(state);
      if (visited.has(key)) return;
      if (node.depth >= maxDepth) return "depth";
      if (visited.size >= maxConfigurations) return "configurations";
      visited.add(key);
      queue.push({ state, depth: node.depth + 1, parent: { node, move } });
    }
  };
}
