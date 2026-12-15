import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// A model whose source is the plan's operations as JSON, so a test states exactly the plan it needs.
export const journeyMeshPlugin = {
  kind: "model",
  parse() {},
  create() {
    return {
      resolveOperation(plan, selector) {
        const operation = plan.operations.find((op) => op.id === selector);
        if (!operation) throw new Error("Unknown fixture operation");
        return operation;
      },
      async compile(source) {
        return { id: "stated-plan", operations: JSON.parse(await readFile(source, "utf8")) };
      },
      materialisation: {
        version: "plan-model/1",
        async resolvePath(source) {
          const operations = JSON.parse(await readFile(source, "utf8"));
          return {
            id: "stated-plan",
            steps: operations.map((operation) => operation.kind === "transition" && operation.interaction.kind === "input"
              ? { kind: "required-movement", operation, sourceStates: [operation.from.id] }
              : operation)
          };
        },
        async complete({ movement }) { return movement.operation; },
        async write(testId) { return JSON.stringify({ testId }); },
        async digest(source) { return createHash("sha256").update(await readFile(source, "utf8")).digest("hex"); }
      }
    };
  }
};
