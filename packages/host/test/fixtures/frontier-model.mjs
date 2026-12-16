import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { journeyMeshPlugin as ujg } from "../../../model-ujg/src/plugin.ts";

/**
 * The UJG model over paths that stop where the page has to be asked: `needs` lists, in order, how many steps resolve
 * before the members of a collection are needed (`before`) and whether the next movement arrives in them, for the
 * journey item named by `segment` or for every one, and `recognition` how its members are found. What the page showed
 * is the representation, which is given back to the model as it is; what was resolved is its history.
 */
export const journeyMeshPlugin = {
  ...ujg,
  parse: ({ needs = [], ...options }, context) => ({ needs, model: ujg.parse(options, context) }),
  create({ needs, model }, context, dependencies) {
    const base = ujg.create(model, context, dependencies);
    const withoutRepresentation = ({ representation: _representation, ...request } = {}) => request;
    const resolution = (history) => createHash("sha256").update(JSON.stringify(history)).digest("hex");
    /** A locator as a need states it: by role and name, or by the selector of a CustomLocator, within the locators around it. */
    const locatorOf = ({ id, role, accessibleName, css, within = [] }) => ({
      id, features: [], contexts: within.map(locatorOf),
      ...(css ? { extensions: { "urn:openuji:playwright:css": { selector: css } } } : { role, ...(accessibleName === undefined ? {} : { accessibleName }) })
    });
    const askedOf = (represented, segment) => needs.find((need) => (need.segment ?? segment) === segment && !(need.collection in represented));
    return {
      ...base,
      async compile(source, journeyId, request) {
        const plan = await base.compile(source, journeyId, withoutRepresentation(request));
        const asked = askedOf(request?.representation ?? {}, request?.segment);
        if (asked) throw new Error(`Journey ${request?.segment} still lacks the members of ${asked.collection}`);
        if (request?.representation === undefined) return plan;
        return { ...plan, source: { ...plan.source, references: { ...plan.source?.references, resolution: resolution(request.representation) } } };
      },
      materialisation: {
        ...base.materialisation,
        async resolvePath(source, journeyId, request, previous) {
          const path = await base.materialisation.resolvePath(source, journeyId, withoutRepresentation(request), undefined);
          const represented = request?.representation ?? {};
          const asked = askedOf(represented, request?.segment);
          const prefix = asked === undefined ? path.steps : path.steps.slice(0, asked.before);
          // A need that `diverges` is answered by a resolution that does not begin as the one before did.
          const diverges = needs.some((need) => need.diverges && need.collection in represented);
          const steps = diverges ? prefix.map((step, index) => index === 1 ? { ...step, id: `${step.id}:moved` } : step) : prefix;
          if (!diverges && previous !== undefined && !isDeepStrictEqual(previous.steps, steps.slice(0, previous.steps.length))) throw new Error("the fixture model was given a history that this resolution does not continue");
          if (asked === undefined) return { ...path, steps };
          const target = steps.at(-1);
          const { within = [], members = [], qualifiers = [] } = asked.recognition ?? {};
          const recognition = {
            collection: asked.collection, within: within.map(locatorOf), arrival: asked.arrival === true,
            members: members.map((member) => ({ id: `${member.id}:binding`, surfaceId: "urn:surface", eventId: "urn:event", requiredInputModalityProfiles: [], locators: [locatorOf(member)] })),
            qualifiers: qualifiers.map(locatorOf)
          };
          return { ...path, steps, history: { steps }, frontier: { target, recognition, identity: asked } };
        },
        // Only where a user is meant to arrive is represented: where focus is belongs to the input mode that was prepared.
        async integrate(_source, { identity: { collection } }, { members, complete, arrival }, representation = {}) {
          const mismatch = arrival !== undefined && arrival.focused !== arrival.intended ? `focus is at member ${arrival.focused}, but a user is meant to arrive at ${arrival.intended}` : undefined;
          return { representation: { ...representation, [collection]: { members, complete, ...(arrival ? { intended: arrival.intended } : {}) } }, ...(mismatch ? { mismatch } : {}) };
        }
      }
    };
  }
};
