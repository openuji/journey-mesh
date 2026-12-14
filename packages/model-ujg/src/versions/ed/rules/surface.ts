// Surface structural rules.
import type { NodeRule } from "../graph.js";
import { requires } from "./core.js";

export const surfaceNodeRules: readonly NodeRule[] = [requires({ Surface: ["graphNode"] })];
