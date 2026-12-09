import type { ResourceOwner } from "@journey-mesh/runner";

const unowned = () => { throw new Error("A component created outside runJourney in this test owns no runner resources"); };

/** Components these tests create directly own no runner resources; each test disposes them itself. */
export const unusedResources: ResourceOwner = Object.freeze({ acquire: unowned, defer: unowned, unconfirmed: unowned });
