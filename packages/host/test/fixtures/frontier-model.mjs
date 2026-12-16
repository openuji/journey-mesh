import { createHash } from "node:crypto";
import { journeyMeshPlugin as ujg } from "../../../model-ujg/src/plugin.ts";

/**
 * The UJG model over paths that stop where the page has to be asked: `needs` lists, in order, how many steps resolve
 * before the members of a collection are needed (`before`) and whether the next movement arrives in them, for the
 * journey item named by `segment` or for every one, and `recognition` how its members are found. What the page showed
 * is what was acquired, which is given back to the model as it is.
 */
export const journeyMeshPlugin = {
  ...ujg,
  parse: ({ needs = [], ...options }, context) => ({ needs, model: ujg.parse(options, context) }),
  create({ needs, model }, context, dependencies) {
    const base = ujg.create(model, context, dependencies);
    const withoutAcquired = ({ acquired: _acquired, ...request } = {}) => request;
    const resolution = (acquired) => createHash("sha256").update(JSON.stringify(acquired)).digest("hex");
    /** A locator as a need states it: by role and name, or by the selector of a CustomLocator, within the locators around it. */
    const locatorOf = ({ id, role, accessibleName, css, within = [] }) => ({
      id, features: [], contexts: within.map(locatorOf),
      ...(css ? { extensions: { "urn:openuji:playwright:css": { selector: css } } } : { role, ...(accessibleName === undefined ? {} : { accessibleName }) })
    });
    const askedOf = (acquired, segment) => needs.find((need) => (need.segment ?? segment) === segment && !(need.collection in acquired));
    const recognitionOf = ({ collection, arrival, recognition: { within = [], members = [], qualifiers = [] } = {} }) => ({
      collection, within: within.map(locatorOf), arrival: arrival === true,
      members: members.map((member) => ({ id: `${member.id}:binding`, surfaceId: "urn:surface", eventId: "urn:event", requiredInputModalityProfiles: [], locators: [locatorOf(member)] })),
      qualifiers: qualifiers.map(locatorOf)
    });
    /** The steps before what is asked. A need that `diverges` is answered by steps that do not begin as the ones before did. */
    const stepsOf = (path, asked, acquired) => {
      const prefix = asked === undefined ? path.steps : path.steps.slice(0, asked.before);
      const diverges = needs.some((need) => need.diverges && need.collection in acquired);
      return diverges ? prefix.map((step, index) => index === 1 ? { ...step, id: `${step.id}:moved` } : step) : prefix;
    };
    return {
      ...base,
      async compile(source, journeyId, request) {
        const plan = await base.compile(source, journeyId, withoutAcquired(request));
        const asked = askedOf(request?.acquired ?? {}, request?.segment);
        if (asked) throw new Error(`Journey ${request?.segment} still lacks the members of ${asked.collection}`);
        if (request?.acquired === undefined) return plan;
        return { ...plan, source: { ...plan.source, references: { ...plan.source?.references, resolution: resolution(request.acquired) } } };
      },
      materialisation: {
        ...base.materialisation,
        async resolvePath(source, journeyId, request, acquire) {
          const path = await base.materialisation.resolvePath(source, journeyId, withoutAcquired(request));
          let acquired = request?.acquired ?? {};
          for (;;) {
            const asked = askedOf(acquired, request?.segment);
            const steps = stepsOf(path, asked, acquired);
            if (asked === undefined) return { ...path, steps, ...(Object.keys(acquired).length ? { acquired } : {}) };
            const partial = { ...path, steps, frontier: { target: steps.at(-1), recognition: recognitionOf(asked), identity: asked } };
            if (!acquire) return partial;
            // Only where a user is meant to arrive is kept: where focus is belongs to the input mode that was prepared.
            const { members, complete, arrival } = await acquire(partial);
            acquired = { ...acquired, [asked.collection]: { members, complete, ...(arrival ? { intended: arrival.intended } : {}) } };
          }
        }
      }
    };
  }
};
