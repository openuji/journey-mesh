// The Scenario resolver and replay over a representation: what resolving once more makes of what was supplied.
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority } from "../../src/planner/authority.js";
import { asKernelView, createKernel } from "../../src/planner/kernel.js";
import { replay } from "../../src/planner/replay.js";
import { scenarioMemberOptions } from "../../src/planner/resolvers/scenario/members.js";
import { scenarioResolver } from "../../src/planner/resolvers/scenario/resolve.js";
import type { RepresentationInput } from "../../src/representation.js";

export function scenarioResolution(model: UjgModel, representation: RepresentationInput, options?: Readonly<Record<string, unknown>>) {
  const kernel = createKernel(model, representation);
  const authority = scenarioAuthority(model, undefined, undefined, scenarioMemberOptions(model, options));
  const resolver = scenarioResolver({}, authority);
  const proposals = resolver.resolve({ model, kernel: asKernelView(kernel) });
  return { kernel, authority, resolver, proposals, result: replay(model, resolver, proposals, kernel, authority) };
}
